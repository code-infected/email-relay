import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import fs from 'fs';
import path from 'path';
import type { DeliveryEvent } from './parser';

export class EventStore {
  private db: SqlJsDatabase | null = null;
  private dbPath: string;
  private seenMessages: Set<string>;
  private ready: Promise<void>;

  private pendingWrites: number = 0;
  private lastFlush: number = Date.now();
  
  // Add these constants
  private readonly FLUSH_THRESHOLD = 1000;  // writes
  private readonly FLUSH_INTERVAL_MS = 500;  // milliseconds

  constructor(dbPath: string = '/data/events.db') {
    this.dbPath = dbPath;
    this.seenMessages = new Set<string>();
    this.ready = this.initialize();
    
    // Set up periodic flush
    setInterval(() => {
      this.flushIfNeeded();
    }, this.FLUSH_INTERVAL_MS);
  }

  private flushIfNeeded(): void {
    const now = Date.now();
    const timeSinceFlush = now - this.lastFlush;
    
    if (this.pendingWrites >= this.FLUSH_THRESHOLD || 
        (this.pendingWrites > 0 && timeSinceFlush >= this.FLUSH_INTERVAL_MS)) {
      this.saveToDisk();
      this.pendingWrites = 0;
      this.lastFlush = now;
    }
  }

  private async initialize(): Promise<void> {
    const SQL = await initSqlJs();

    if (fs.existsSync(this.dbPath)) {
      const buffer = fs.readFileSync(this.dbPath);
      this.db = new SQL.Database(buffer);
    } else {
      const dir = path.dirname(this.dbPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      this.db = new SQL.Database();
    }

    this.db.run(`
      CREATE TABLE IF NOT EXISTS delivery_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        recipient TEXT NOT NULL,
        event_type TEXT NOT NULL,
        status TEXT NOT NULL,
        bounce_type TEXT,
        reason TEXT,
        timestamp TEXT NOT NULL,
        raw_event TEXT
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS suppression_list (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        email TEXT NOT NULL,
        reason TEXT NOT NULL,
        bounce_type TEXT NOT NULL,
        suppressed_at TEXT NOT NULL,
        UNIQUE(tenant_id, email)
      )
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_suppression_lookup
      ON suppression_list (tenant_id, email)
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_tenant_timestamp
      ON delivery_events (tenant_id, timestamp)
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_message_id
      ON delivery_events (message_id)
    `);

    this.db.run(`
      CREATE INDEX IF NOT EXISTS idx_event_type
      ON delivery_events (event_type)
    `);

    this.saveToDisk();
  }

  private saveToDisk(): void {
    if (!this.db) return;
    const data = this.db.export();
    const buffer = Buffer.from(data);
    const dir = path.dirname(this.dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.dbPath, buffer);
  }

  async isDuplicate(messageId: string, eventType: string): Promise<boolean> {
    await this.ready;
    const key = `${messageId}:${eventType}`;
    if (this.seenMessages.has(key)) return true;

    const stmt = this.db!.prepare(
      'SELECT id FROM delivery_events WHERE message_id = ? AND event_type = ? LIMIT 1'
    );
    stmt.bind([messageId, eventType]);
    const exists = stmt.step();
    stmt.free();
    return exists;
  }

  async store(event: DeliveryEvent): Promise<boolean> {
    await this.ready;
    const dedupKey = `${event.message_id}:${event.event_type}`;

    if (this.seenMessages.has(dedupKey)) {
      return false;
    }

    try {
      this.db!.run(
        `INSERT INTO delivery_events (tenant_id, message_id, recipient, event_type, status, bounce_type, reason, timestamp, raw_event)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          event.tenant_id,
          event.message_id,
          event.recipient,
          event.event_type,
          event.status,
          event.bounce_type || null,
          event.reason || null,
          event.timestamp,
          JSON.stringify(event.raw_event),
        ]
      );

      // Auto-suppress hard bounces and blocks
      if (event.event_type === 'bounce' && event.bounce_type) {
        await this.addToSuppression(event);
      }
      
      this.seenMessages.add(dedupKey);
      this.pendingWrites++;
      
      // Flush if threshold reached
      this.flushIfNeeded();

      if (this.seenMessages.size > 10000) {
        const iter = this.seenMessages.values();
        for (let i = 0; i < 1000; i++) {
          const val = iter.next();
          if (val.done) break;
          this.seenMessages.delete(val.value);
        }
      }

      return true;
    } catch (err) {
      console.error('Failed to store event:', err);
      return false;
    }
  }

  async queryByTenant(tenantId: string, limit: number = 100): Promise<DeliveryEvent[]> {
    await this.ready;
    const stmt = this.db!.prepare(
      'SELECT * FROM delivery_events WHERE tenant_id = ? ORDER BY timestamp DESC LIMIT ?'
    );
    stmt.bind([tenantId, limit]);
    const rows: Array<Record<string, unknown>> = [];

    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();

    return rows.map(this.rowToEvent);
  }

  async queryByMessageId(messageId: string): Promise<DeliveryEvent[]> {
    await this.ready;
    const stmt = this.db!.prepare(
      'SELECT * FROM delivery_events WHERE message_id = ? ORDER BY timestamp ASC'
    );
    stmt.bind([messageId]);
    const rows: Array<Record<string, unknown>> = [];

    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    stmt.free();

    return rows.map(this.rowToEvent);
  }

  private rowToEvent(row: Record<string, unknown>): DeliveryEvent {
    return {
      tenant_id: row.tenant_id as string,
      message_id: row.message_id as string,
      recipient: row.recipient as string,
      event_type: row.event_type as DeliveryEvent['event_type'],
      status: row.status as DeliveryEvent['status'],
      bounce_type: (row.bounce_type as DeliveryEvent['bounce_type']) || undefined,
      reason: (row.reason as string) || undefined,
      timestamp: row.timestamp as string,
      raw_event: row.raw_event ? JSON.parse(row.raw_event as string) : {},
    };
  }

  async shouldSuppress(tenantId: string, email: string): Promise<boolean> {
    await this.ready;
    const stmt = this.db!.prepare(
      'SELECT id FROM suppression_list WHERE tenant_id = ? AND email = ? LIMIT 1'
    );
    stmt.bind([tenantId, email.toLowerCase()]);
    const exists = stmt.step();
    stmt.free();
    return exists;
  }

  async addToSuppression(event: DeliveryEvent): Promise<void> {
    await this.ready;
    
    // Only suppress hard bounces and blocks
    if (event.bounce_type !== 'hard' && event.bounce_type !== 'block') {
      return;
    }
    
    try {
      this.db!.run(
        `INSERT OR IGNORE INTO suppression_list (tenant_id, email, reason, bounce_type, suppressed_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          event.tenant_id,
          event.recipient.toLowerCase(),
          event.reason || 'Unknown',
          event.bounce_type,
          new Date().toISOString(),
        ]
      );
      
      console.log(`[SUPPRESSION] Added ${event.recipient} for ${event.tenant_id} (${event.bounce_type})`);
      this.pendingWrites++;
      this.flushIfNeeded();
    } catch (err) {
      console.error('Failed to add suppression:', err);
    }
  }
}
