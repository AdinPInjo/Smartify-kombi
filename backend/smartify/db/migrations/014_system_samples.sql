-- Raspberry Pi health every 5 minutes, for the System page history.
CREATE TABLE system_samples (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    cpu_temp_c       REAL,
    load_1m          REAL,
    memory_used_pct  REAL,
    disk_free_bytes  INTEGER,
    database_bytes   INTEGER,
    -- vcgencmd get_throttled bits: 0 under-voltage now, 1 frequency capped now,
    -- 2 throttled now, 3 soft temperature limit now; 16-19 the same "since boot"
    throttled        INTEGER,
    created_at       INTEGER NOT NULL
);
CREATE INDEX idx_system_samples_time ON system_samples (created_at);
