import fs from 'node:fs';
import path from 'node:path';
import { stopWebSession } from './engines/web-engine.mjs';
import { stopDesktopSession } from './engines/desktop-engine.mjs';
import { getDefaultRecordingsRoot } from './utils/paths.mjs';

export class SessionManager {
  constructor() {
    this.active = new Map();
    this.completed = [];
    this._installShutdownHooks();
  }

  addActive(session) {
    this.active.set(session.id, session);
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
    this.completed.unshift(report);
    if (this.completed.length > 50) {
      this.completed.pop();
    }
  }

  findVideoPath(videoPathOrSessionId) {
    if (videoPathOrSessionId && fs.existsSync(videoPathOrSessionId)) {
      return path.resolve(videoPathOrSessionId);
    }
    const match = this.completed.find((r) => r.sessionId === videoPathOrSessionId);
    if (match?.videoPath && fs.existsSync(match.videoPath)) {
      return match.videoPath;
    }
    // Check recordings directory on disk for a session-report.json
    const diskReport = path.join(
      getDefaultRecordingsRoot(),
      String(videoPathOrSessionId || ''),
      'session-report.json'
    );
    if (fs.existsSync(diskReport)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(diskReport, 'utf8'));
        if (parsed.videoPath && fs.existsSync(parsed.videoPath)) {
          return parsed.videoPath;
        }
      } catch {
        // ignore
      }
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
      recentCompleted: this.completed.slice(0, 20),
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
