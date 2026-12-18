// Project backup / restore.
//
// Every project is a single self-contained sql.js database file, so a backup
// is a flushed copy of that file plus a small JSON manifest. Backups live
// under ~/.mythpen/backups/<project-file-uuid>/ and never include config.db
// (which holds API keys).

const fs = require('fs');
const path = require('path');
const { randomUUID, createHash } = require('crypto');
const db = require('./db');
const Sentry = require('./instrument');

const BACKUP_DIR = path.join(db.DATA_DIR, 'backups');

const VALID_REASONS = new Set(['manual', 'auto', 'pre-ai', 'pre-migration', 'before-restore', 'shutdown']);
const MAX_AUTO_BACKUPS = 10;
const DAILY_KEEP_DAYS = 7;
const MAX_BEFORE_RESTORE_BACKUPS = 5;
const MAX_AUTO_BYTES = 200 * 1024 * 1024;

// Overridable for tests/dev via env; production uses the documented defaults.
const AUTO_MIN_INTERVAL_MS = Number(process.env.MYTHPEN_BACKUP_MIN_INTERVAL_MS) || 10 * 60 * 1000;
const AUTO_IDLE_MS = Number(process.env.MYTHPEN_BACKUP_IDLE_MS) || 60 * 1000;
const SCHEDULER_TICK_MS = Number(process.env.MYTHPEN_BACKUP_TICK_MS) || 30 * 1000;

function backupError(message, status = 400, code = 'BACKUP_ERROR') {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.recoverable = true;
  return err;
}

function getProjectRow(projectName) {
  if (!projectName) throw backupError('缺少项目名称', 400, 'INVALID_PARAMS');
  const row = db.dbGet('SELECT name, file_path FROM recent_projects WHERE name = ?', [projectName]);
  if (!row) throw backupError(`项目"${projectName}"不存在`, 404, 'PROJECT_NOT_FOUND');
  return row;
}

function projectIdFromPath(filePath) {
  const base = path.basename(filePath).replace(/\.mythpen\.db$/i, '')
  if (/^[0-9a-f-]{20,}$/i.test(base)) return base
  // Legacy/non-UUID paths: sanitize and append a short hash to avoid collisions.
  const safe = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '') || 'project'
  const suffix = createHash('sha1').update(filePath).digest('hex').slice(0, 8)
  return `${safe}-${suffix}`
}

function hashFile(filePath) {
  const hash = createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

function backupDirForFile(filePath) {
  return path.join(BACKUP_DIR, projectIdFromPath(filePath));
}

function isValidBackupId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9._-]{1,140}$/.test(id);
}

function metaPath(dir, id) {
  return path.join(dir, `${id}.json`);
}

function backupDbPath(dir, id) {
  return path.join(dir, `${id}.mythpen.db`);
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

function newBackupId(reason) {
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}-${pad(d.getUTCMilliseconds(), 3)}`;
  return `${stamp}-${reason}-${randomUUID().slice(0, 4)}`;
}

/** 'auto' | 'manual' — whether background/automatic backups are enabled. */
function getBackupTriggerMode() {
  try {
    const rows = db.dbQuery("SELECT key, value FROM app_settings WHERE key IN ('backup_trigger','backup_enabled')");
    const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    if (map.backup_trigger === 'auto' || map.backup_trigger === 'manual') return map.backup_trigger;
    // Legacy installs only have backup_enabled; honour an explicit opt-out.
    if (map.backup_enabled === 'false') return 'manual';
  } catch { /* config DB not ready */ }
  return 'auto';
}

function readBackupManifest(dir) {
  if (!fs.existsSync(dir)) return [];
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const items = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    if (!isValidBackupId(id)) continue;
    try {
      const fullDb = backupDbPath(dir, id);
      if (!fs.existsSync(fullDb)) continue;
      const meta = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (!meta || typeof meta !== 'object') continue;
      items.push({ ...meta, id });
    } catch { /* skip corrupt manifest */ }
  }
  items.sort((a, b) => {
    const ta = Date.parse(a.createdAt) || 0;
    const tb = Date.parse(b.createdAt) || 0;
    return tb - ta || String(b.id).localeCompare(String(a.id));
  });
  return items;
}

function getLatestBackupMeta(filePath) {
  return readBackupManifest(backupDirForFile(filePath))[0] || null;
}

function enforceRetention(filePath) {
  const dir = backupDirForFile(filePath);
  const items = readBackupManifest(dir);
  const auto = [];
  const restore = [];
  for (const item of items) {
    if (item.reason === 'manual') continue;
    if (item.reason === 'before-restore') restore.push(item);
    else auto.push(item);
  }

  const keep = new Set();
  auto.slice(0, MAX_AUTO_BACKUPS).forEach((item) => keep.add(item.id));

  // Keep the newest backup of each of the last few days.
  const days = new Set();
  for (const item of auto) {
    const day = String(item.createdAt || '').slice(0, 10);
    if (!day || days.has(day)) continue;
    if (days.size >= DAILY_KEEP_DAYS) break;
    days.add(day);
    keep.add(item.id);
  }

  restore.slice(0, MAX_BEFORE_RESTORE_BACKUPS).forEach((item) => keep.add(item.id));

  // Size cap across kept automatic backups (newest always kept).
  let autoBytes = 0;
  for (const item of auto) {
    if (keep.has(item.id)) autoBytes += Number(item.size) || 0;
  }
  for (let i = auto.length - 1; i >= 0 && autoBytes > MAX_AUTO_BYTES; i--) {
    const item = auto[i];
    if (!keep.has(item.id) || item.id === auto[0]?.id) continue;
    keep.delete(item.id);
    autoBytes -= Number(item.size) || 0;
  }

  const removeList = [
    ...auto.filter((item) => !keep.has(item.id)),
    ...restore.slice(MAX_BEFORE_RESTORE_BACKUPS),
  ];
  for (const item of removeList) {
    try {
      fs.rmSync(backupDbPath(dir, item.id), { force: true });
      fs.rmSync(metaPath(dir, item.id), { force: true });
    } catch (err) {
      console.warn(`[Backup] Failed to prune backup ${item.id}:`, err.message);
    }
  }
}

function copyIntoBackup({ filePath, projectName, reason, schemaVersion, wordCount, chapterCount, stat, contentHash }) {
  const dir = backupDirForFile(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const id = newBackupId(reason);
  const target = backupDbPath(dir, id);
  try {
    fs.copyFileSync(filePath, target);
  } catch (err) {
    try { fs.rmSync(target, { force: true }); } catch { /* ignore */ }
    throw backupError(`写入备份失败：${err.message}`, 500, 'BACKUP_WRITE_FAILED');
  }
  const meta = {
    id,
    projectId: projectIdFromPath(filePath),
    projectName,
    reason,
    createdAt: new Date().toISOString(),
    size: stat.size,
    sourceMtimeMs: stat.mtimeMs,
    sourceSize: stat.size,
    contentHash: contentHash || null,
    schemaVersion,
    wordCount: Number(wordCount) || 0,
    chapterCount: Number(chapterCount) || 0,
  };
  writeJsonAtomic(metaPath(dir, id), meta);
  return meta;
}

/**
 * Create a backup of a project. By default automatic reasons skip when the
 * database file has not changed since the newest backup; manual backups always
 * create a new entry.
 */
function createBackup(projectName, reason = 'manual', options = {}) {
  if (!VALID_REASONS.has(reason)) throw backupError(`无效的备份原因: ${reason}`, 400, 'INVALID_PARAMS');
  const row = getProjectRow(projectName);
  const filePath = row.file_path;

  if (db.isProjectOpen(filePath)) {
    try {
      db.getProjectDb(projectName).flush();
    } catch (err) {
      throw backupError(`刷新项目数据失败：${err.message}`, 500, 'BACKUP_FLUSH_FAILED');
    }
  }
  if (!fs.existsSync(filePath)) {
    throw backupError('项目文件不存在，无法备份', 404, 'PROJECT_FILE_NOT_FOUND');
  }

  const stat = fs.statSync(filePath);
  let contentHash = null;
  if (reason !== 'manual' && !options.force) {
    const latest = getLatestBackupMeta(filePath);
    if (latest && latest.sourceMtimeMs === stat.mtimeMs && latest.sourceSize === stat.size) {
      return { skipped: true, backup: latest };
    }
    if (latest && latest.contentHash) {
      try {
        contentHash = hashFile(filePath);
        if (contentHash === latest.contentHash) return { skipped: true, backup: latest };
      } catch { /* fall through and back up */ }
    }
  }
  if (!contentHash) {
    try { contentHash = hashFile(filePath); } catch { contentHash = null; }
  }

  let info = null;
  if (db.isProjectOpen(filePath)) {
    try {
      const wcRow = db.projectGet(projectName, "SELECT value FROM project_meta WHERE key = 'word_count'");
      const ccRow = db.projectGet(projectName, 'SELECT COUNT(*) AS c FROM chapters');
      info = {
        schemaVersion: db.PROJECT_SCHEMA_VERSION,
        wordCount: parseInt(wcRow?.value || '0', 10) || 0,
        chapterCount: ccRow?.c || 0,
      };
    } catch { /* fall back to file inspection */ }
  }
  if (!info) {
    const inspected = db.inspectProjectFile(filePath);
    info = {
      schemaVersion: inspected.schemaVersion || 0,
      wordCount: inspected.wordCount || 0,
      chapterCount: inspected.chapterCount || 0,
    };
  }

  const meta = copyIntoBackup({
    filePath,
    projectName: row.name,
    reason,
    schemaVersion: info.schemaVersion,
    wordCount: info.wordCount,
    chapterCount: info.chapterCount,
    stat,
    contentHash,
  });
  try { enforceRetention(filePath); } catch (err) { console.warn('[Backup] Retention failed:', err.message); }
  return { skipped: false, backup: meta };
}

/**
 * Called by db.openProjectDb before running schema migrations. Only runs when
 * automatic backups are enabled.
 */
function backupBeforeMigration(filePath, fromVersion) {
  if (getBackupTriggerMode() !== 'auto') return null;
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  let contentHash = null;
  try { contentHash = hashFile(filePath); } catch { contentHash = null; }
  const latest = getLatestBackupMeta(filePath);
  if (latest && latest.reason === 'pre-migration' && latest.sourceSize === stat.size && latest.contentHash && latest.contentHash === contentHash) {
    return latest;
  }
  let row = null;
  try {
    row = db.dbGet('SELECT name FROM recent_projects WHERE file_path = ?', [filePath]);
  } catch { /* registry may not be ready */ }
  const inspected = db.inspectProjectFile(filePath);
  const meta = copyIntoBackup({
    filePath,
    projectName: row?.name || inspected.name || '',
    reason: 'pre-migration',
    schemaVersion: fromVersion,
    wordCount: inspected.wordCount || 0,
    chapterCount: inspected.chapterCount || 0,
    stat,
    contentHash,
  });
  try { enforceRetention(filePath); } catch { /* non-fatal */ }
  console.log(`[Backup] Pre-migration backup created (v${fromVersion}): ${meta.id}`);
  return meta;
}

function listBackups(projectName) {
  const row = getProjectRow(projectName);
  return readBackupManifest(backupDirForFile(row.file_path));
}

function resolveBackup(projectName, id) {
  if (!isValidBackupId(id)) throw backupError('无效的备份 ID', 400, 'INVALID_PARAMS');
  const row = getProjectRow(projectName);
  const dir = backupDirForFile(row.file_path);
  const file = backupDbPath(dir, id);
  if (!fs.existsSync(file)) throw backupError('备份不存在或已被删除', 404, 'BACKUP_NOT_FOUND');
  const manifest = readBackupManifest(dir).find((item) => item.id === id);
  const meta = manifest || {
    id,
    projectId: projectIdFromPath(row.file_path),
    projectName: row.name,
    reason: 'auto',
    createdAt: fs.statSync(file).mtime.toISOString(),
    size: fs.statSync(file).size,
    schemaVersion: 0,
    wordCount: 0,
    chapterCount: 0,
  };
  return { row, file, meta };
}

function getBackupFilePath(projectName, id) {
  return resolveBackup(projectName, id).file;
}

function deleteBackup(projectName, id) {
  if (!isValidBackupId(id)) throw backupError('无效的备份 ID', 400, 'INVALID_PARAMS');
  const row = getProjectRow(projectName);
  const dir = backupDirForFile(row.file_path);
  const file = backupDbPath(dir, id);
  const manifest = metaPath(dir, id);
  if (!fs.existsSync(file) && !fs.existsSync(manifest)) {
    throw backupError('备份不存在或已被删除', 404, 'BACKUP_NOT_FOUND');
  }
  fs.rmSync(file, { force: true });
  fs.rmSync(manifest, { force: true });
  return { deleted: id };
}

function restoreBackup(projectName, id) {
  const { row, file: backupFile, meta } = resolveBackup(projectName, id);
  const filePath = row.file_path;

  const inspected = db.inspectProjectFile(backupFile);
  if (!inspected.ok) {
    throw backupError('备份文件已损坏或不完整，无法恢复', 400, 'BACKUP_CORRUPT');
  }
  if (inspected.schemaVersion > db.PROJECT_SCHEMA_VERSION) {
    throw backupError('备份来自更新版本的 Mythpen，请升级应用后再恢复', 409, 'BACKUP_SCHEMA_TOO_NEW');
  }

  // Keep the current state recoverable even if the restore is a mistake.
  let safetyBackupId = null;
  if (fs.existsSync(filePath) || db.isProjectOpen(filePath)) {
    try {
      const safety = createBackup(projectName, 'before-restore', { force: true });
      safetyBackupId = safety.backup?.id || null;
    } catch (err) {
      throw backupError(`恢复前备份当前项目失败：${err.message}`, 500, 'BACKUP_SAFETY_FAILED');
    }
  }

  try {
    db.closeProjectDb(filePath);
  } catch (err) {
    throw backupError(`关闭项目数据库失败：${err.message}`, 500, 'RESTORE_FAILED');
  }

  const tmpPath = `${filePath}.restore-${process.pid}-${Date.now()}.tmp`;
  try {
    fs.copyFileSync(backupFile, tmpPath);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    try {
      db.openProjectDb(filePath, { skipPreMigrationBackup: true });
    } catch { /* best effort reopen */ }
    throw backupError(`恢复失败：${err.message}`, 500, 'RESTORE_FAILED');
  }

  let handle;
  try {
    handle = db.openProjectDb(filePath, { skipPreMigrationBackup: true });
  } catch (err) {
    throw backupError(`恢复后打开项目失败：${err.message}`, 500, 'RESTORE_FAILED');
  }

  // Keep the current registered project name even when the backup predates a rename.
  try {
    handle.prepare("INSERT OR REPLACE INTO project_meta (key, value) VALUES ('name', ?)").run(row.name);
    db.recalculateWordCount(projectName);
    handle.flush();
    const wcRow = db.projectGet(projectName, "SELECT value FROM project_meta WHERE key = 'word_count'");
    const ccRow = db.projectGet(projectName, 'SELECT COUNT(*) AS c FROM chapters');
    db.dbExecute("UPDATE recent_projects SET word_count = ?, last_opened = datetime('now') WHERE name = ?", [
      parseInt(wcRow?.value || '0', 10) || 0,
      row.name,
    ]);
    return {
      success: true,
      restored: meta,
      safetyBackupId,
      wordCount: parseInt(wcRow?.value || '0', 10) || 0,
      chapterCount: ccRow?.c || 0,
    };
  } catch (err) {
    throw backupError(`恢复后更新项目信息失败：${err.message}`, 500, 'RESTORE_FAILED');
  }
}

// ─── Automatic backup triggers ───

const tracked = new Map();

function maybeAutoBackup(projectName, reason = 'pre-ai') {
  if (!projectName || getBackupTriggerMode() !== 'auto') return null;
  try {
    return createBackup(projectName, reason, {});
  } catch (err) {
    console.warn(`[Backup] ${reason} backup skipped for "${projectName}":`, err.message);
    return null;
  }
}

function backupOpenProjectsOnShutdown() {
  if (getBackupTriggerMode() !== 'auto') return;
  let openProjects = [];
  try {
    openProjects = db.listOpenProjects();
  } catch {
    return;
  }
  for (const { name, handle } of openProjects) {
    try {
      // Untouched projects opened only for listing do not need a shutdown backup.
      if (handle?.getMutationVersion?.() === 0) continue;
      const result = createBackup(name, 'shutdown', {});
      if (!result.skipped) console.log(`[Backup] Shutdown backup created for "${name}"`);
    } catch (err) {
      console.warn(`[Backup] Shutdown backup failed for "${name}":`, err.message);
    }
  }
}

let schedulerTimer = null;

function schedulerTick() {
  if (getBackupTriggerMode() !== 'auto') return;
  let openProjects;
  try {
    openProjects = db.listOpenProjects();
  } catch {
    return;
  }
  const now = Date.now();
  const openPaths = new Set();
  for (const { name, filePath, handle } of openProjects) {
    openPaths.add(filePath);
    let version = 0;
    try {
      version = handle.getMutationVersion();
    } catch { /* ignore */ }
    let state = tracked.get(filePath);
    if (!state) {
      state = { lastVersion: 0, changedAt: 0, backedVersion: -1 };
      tracked.set(filePath, state);
    }
    if (version !== state.lastVersion) {
      state.lastVersion = version;
      state.changedAt = now;
    }
    if (state.backedVersion >= 0 && state.backedVersion === version) continue;
    if (state.changedAt === 0) continue;
    if (now - state.changedAt < AUTO_IDLE_MS) continue;

    let latest = null;
    try {
      latest = getLatestBackupMeta(filePath);
    } catch { /* ignore */ }
    if (latest) {
      const latestAt = Date.parse(latest.createdAt);
      if (Number.isFinite(latestAt) && now - latestAt < AUTO_MIN_INTERVAL_MS) continue;
    }
    try {
      const result = createBackup(name, 'auto', {});
      state.backedVersion = version;
      if (!result.skipped) console.log(`[Backup] Auto backup created for "${name}": ${result.backup.id}`);
    } catch (err) {
      console.warn(`[Backup] Auto backup failed for "${name}":`, err.message);
      state.changedAt = now;
      Sentry.captureException(err, { tags: { area: 'backup_auto' } });
    }
  }
  for (const filePath of tracked.keys()) {
    if (!openPaths.has(filePath)) tracked.delete(filePath);
  }
}

function startBackupScheduler() {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(schedulerTick, SCHEDULER_TICK_MS);
  schedulerTimer.unref?.();
}

function stopBackupScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

function deleteProjectBackups(filePath) {
  if (!filePath) return
  const dir = backupDirForFile(filePath)
  fs.rmSync(dir, { recursive: true, force: true })
}

module.exports = {
  BACKUP_DIR,
  createBackup,
  backupBeforeMigration,
  listBackups,
  deleteBackup,
  restoreBackup,
  getBackupFilePath,
  getBackupTriggerMode,
  maybeAutoBackup,
  backupOpenProjectsOnShutdown,
  startBackupScheduler,
  stopBackupScheduler,
  schedulerTick,
  enforceRetention,
  deleteProjectBackups,
};
