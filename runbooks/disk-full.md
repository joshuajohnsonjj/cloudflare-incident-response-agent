# Disk full

tags: disk, storage, orders-db, wal, no-space-left, volume

## When to use
Errors such as "No space left on device", "could not write to file", or a database going read-only. Writes fail while reads may still work. Typical on orders-db when WAL files, logs, or a runaway table fill the volume.

## Steps
1. Confirm the volume: `df -h` and `df -i` (inodes) on the affected host, and find which mount is at 100%.
2. Find the biggest consumers: `du -xh --max-depth=2 /var/lib/postgresql | sort -h | tail`. Check WAL (`pg_wal`), logs, and temp files first.
3. Check for a stuck replication slot or failed archiver holding WAL: `SELECT slot_name, active, pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)) FROM pg_replication_slots;`.
4. Free space safely: rotate or compress logs, remove old temp files, and drop an inactive replication slot only after confirming the replica is gone. Never delete files in `pg_wal` by hand.
5. If a table or index grew unexpectedly, find it with `SELECT relname, pg_size_pretty(pg_total_relation_size(oid)) FROM pg_class ORDER BY pg_total_relation_size(oid) DESC LIMIT 10;`.
6. Expand the volume if cleanup is not enough, then restart or promote the database if it went read-only.
7. Verify writes succeed, free space is above 20%, and add a disk-usage alert at 80%.

## Escalation
Escalate to the database on-call immediately if the primary is read-only, and to the data owner before removing any application data.
