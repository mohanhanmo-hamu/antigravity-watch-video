import fs from 'node:fs';
import path from 'node:path';
import { stopWebSession } from './engines/web-engine.mjs';
import { stopDesktopSession } from './engines/desktop-engine.mjs';
import { getDefaultRecordingsRoot } from './utils/paths.mjs';

const ALLOWED_MEDIA_EXTS = new Set(['.mp4', '.webm', '.mp3', '.wav', '.png', '.jpg', '.jpeg']);

export class SessionManager {
  constructor() {
    this.active = new Map();
    this.completed = [];
    this.allowedRoots = new Set([path.resolve(getDefaultRecordingsRoot())]);
    this._installShutdownHooks();
  }

  addActive(session) {
    this.active.set(session.id, session);
    if (session.sessionDir) {
      this.allowedRoots.add(path.resolve(session.sessionDir));
      this.allowedRoots.add(path.resolve(path.dirname(session.sessionDir)));
    }
    return session;
  }

  getActive(sessionId) {
    if (sessionId) {
      const found = this.active.get(sessionId);
      if (!found) {
        throw new Error(
          `No active recording session found with id "${sessionId}". Active sessions: ${[...this.active.keys()].join(', ') || 'none'}`
        );
      }
      return found;
    }
    if (this.active.size === 1) {
      return [...this.active.values()][0];
    }
    if (this.active.size === 0) {
      throw new Error('No active recording session. Start one with start_web_recording or start_desktop_recording.');
    }
    throw new Error(
      `Multiple active sessions (${[...this.active.keys()].join(', ')}). Pass an explicit sessionId.`
    );
  }

  markCompleted(sessionId, report) {
    this.active.delete(sessionId);
    if (report?.sessionDir) {
      this.allowedRoots.add(path.resolve(report.sessionDir));
    }
    this.completed.unshift(report);
    if (this.completed.length > 50) {
      this.completed.pop();
    }
  }

  registerAllowedFile(filePath) {
    if (!filePath) return;
    const dir = path.dirname(path.resolve(filePath));
    this.allowedRoots.add(dir);
  }

  isAllowedMediaPath(filePath) {
    if (!filePath) return false;
    const abs = path.resolve(filePath);
    const ext = path.extname(abs).toLowerCase();
    if (!ALLOWED_MEDIA_EXTS.has(ext)) return false;
    if (!fs.existsSync(abs)) return false;

    const absLower = process.platform === 'win32' ? abs.toLowerCase() : abs;
    for (const root of this.allowedRoots) {
      const r = process.platform === 'win32' ? root.toLowerCase() : root;
      if (absLower === r || absLower.startsWith(`${r}${path.sep}`)) {
        return true;
      }
    }
    return false;
  }

  _collectClips(sessionDir) {
    const clipsDir = path.join(sessionDir, 'clips');
    if (!fs.existsSync(clipsDir)) return [];
    try {
      return fs
        .readdirSync(clipsDir)
        .filter((f) => ALLOWED_MEDIA_EXTS.has(path.extname(f).toLowerCase()))
        .map((f) => path.join(clipsDir, f));
    } catch {
      return [];
    }
  }

  listCompletedWithDisk(limit = 20) {
    const byId = new Map();
    for (const r of this.completed) {
      if (r?.sessionId) {
        byId.set(r.sessionId, {
          ...r,
          clips: r.sessionDir ? this._collectClips(r.sessionDir) : [],
        });
      }
    }

    // Scan default recordings root on disk so UI player works across server restarts
    const root = getDefaultRecordingsRoot();
    if (fs.existsSync(root)) {
      const dirs = fs
        .readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => {
          const full = path.join(root, d.name);
          return { full, mtimeMs: fs.statSync(full).mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, limit);

      for (const d of dirs) {
        const reportPath = path.join(d.full, 'session-report.json');
        if (!fs.existsSync(reportPath)) continue;
        try {
          const parsed = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
          if (parsed?.sessionId && !byId.has(parsed.sessionId)) {
            this.allowedRoots.add(path.resolve(d.full));
            byId.set(parsed.sessionId, {
              ...parsed,
              clips: this._collectClips(d.full),
            });
          }
        } catch {
          // ignore malformed report
        }
      }
    }

    return [...byId.values()].slice(0, limit);
  }

  findSessionReport(sessionIdOrPath) {
    const all = this.listCompletedWithDisk(50);
    if (!sessionIdOrPath) return all[0] || null;
    const byId = all.find((s) => s.sessionId === sessionIdOrPath);
    if (byId) return byId;
    const abs = path.resolve(sessionIdOrPath);
    const byVideo = all.find(
      (s) => s.videoPath && path.resolve(s.videoPath) === abs
    );
    if (byVideo) return byVideo;
    if (fs.existsSync(abs)) {
      this.registerAllowedFile(abs);
      return {
        sessionId: path.basename(path.dirname(abs)) || 'external-file',
        engine: 'external',
        sessionDir: path.dirname(abs),
        videoPath: abs,
        clips: this._collectClips(path.dirname(abs)),
        markers: [],
      };
    }
    return null;
  }

  findVideoPath(videoPathOrSessionId) {
    if (videoPathOrSessionId && fs.existsSync(videoPathOrSessionId)) {
      const abs = path.resolve(videoPathOrSessionId);
      this.registerAllowedFile(abs);
      return abs;
    }
    const match = this.completed.find((r) => r.sessionId === videoPathOrSessionId);
    if (match?.videoPath && fs.existsSync(match.videoPath)) {
      return match.videoPath;
    }
    const diskReport = path.join(
      getDefaultRecordingsRoot(),
      String(videoPathOrSessionId || ''),
      'session-report.json'
    );
    if (fs.existsSync(diskReport)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(diskReport, 'utf8'));
        if (parsed.videoPath && fs.existsSync(parsed.videoPath)) {
          this.allowedRoots.add(path.resolve(path.dirname(diskReport)));
          return parsed.videoPath;
        }
      } catch {}
    }
    throw new Error(`Could not resolve video file or completed sessionId: ${videoPathOrSessionId}`);
  }

  listAll() {
    const activeList = [...this.active.values()].map((s) => ({
      sessionId: s.id,
      engine: s.engine,
      status: s.status,
      sessionDir: s.sessionDir,
      elapsedSec: Number(((Date.now() - s.recordingStartMs) / 1000).toFixed(2)),
    }));
    return {
      active: activeList,
      recentCompleted: this.listCompletedWithDisk(20),
    };
  }

  cleanupOldRecordings({ keepLatest = 10, outputDir = null } = {}) {
    const root = outputDir ? path.resolve(outputDir) : getDefaultRecordingsRoot();
    if (!fs.existsSync(root)) {
      return { root, removed: [], kept: 0 };
    }
    const activeDirs = new Set([...this.active.values()].map((s) => path.resolve(s.sessionDir)));
    const entries = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => {
        const full = path.join(root, d.name);
        const stat = fs.statSync(full);
        return { name: d.name, full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const removed = [];
    const keep = Math.max(0, Number(keepLatest ?? 10));
    entries.forEach((entry, idx) => {
      if (idx >= keep && !activeDirs.has(path.resolve(entry.full))) {
        fs.rmSync(entry.full, { recursive: true, force: true });
        removed.push(entry.full);
      }
    });

    return {
      root,
      removedCount: removed.length,
      removed,
      kept: entries.length - removed.length,
    };
  }

  async shutdownAll() {
    const sessions = [...this.active.values()];
    this.active.clear();
    await Promise.allSettled(
      sessions.map((s) =>
        s.engine === 'web' ? stopWebSession(s) : stopDesktopSession(s)
      )
    );
  }

  _installShutdownHooks() {
    const handleSignal = async () => {
      await this.shutdownAll().catch(() => {});
      process.exit(0);
    };
    process.once('SIGINT', handleSignal);
    process.once('SIGTERM', handleSignal);
  }
}
