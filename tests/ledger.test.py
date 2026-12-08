"""Runnable SQLite constraint/CAS check; isolated in-memory database."""
import sqlite3
import re
from pathlib import Path
sql = Path(__file__).parents[1].joinpath('db/migrations/0001_initial.sql').read_text()
db = sqlite3.connect(':memory:')
db.executescript(sql)
db.executescript(Path(__file__).parents[1].joinpath('db/migrations/0002_wallet_auth.sql').read_text())
db.execute("INSERT INTO workspaces VALUES ('w','u','Test',0,'{}','initial')")
assert db.execute("UPDATE workspaces SET version=1,mutation='a' WHERE id='w' AND version=0").rowcount == 1
assert db.execute("UPDATE workspaces SET version=1,mutation='b' WHERE id='w' AND version=0").rowcount == 0
db.execute("INSERT INTO audit SELECT 'b','w','u','edit',1,'now','{}' WHERE EXISTS(SELECT 1 FROM workspaces WHERE id='w' AND mutation='b')")
assert db.execute('SELECT COUNT(*) FROM audit').fetchone()[0] == 0
# Exercise the route's actual nonce statement: losing CAS must not consume a
# signature, while the winner consumes it and replay rolls back its update.
route = Path(__file__).parents[1].joinpath('server/workspace.ts').read_text()
nonce_sql = re.search(r"'(INSERT INTO signed_nonces[^']+)'", route).group(1)
assert db.execute(nonce_sql, ('unused', 1000, 'w', 'b')).rowcount == 0
assert db.execute(nonce_sql, ('used', 1000, 'w', 'a')).rowcount == 1
db.commit()
try:
    with db:
        db.execute("UPDATE workspaces SET version=2,mutation='c' WHERE id='w' AND version=1")
        db.execute(nonce_sql, ('used', 1000, 'w', 'c'))
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError('A used signed-change nonce must reject replay')
assert db.execute("SELECT version,mutation FROM workspaces WHERE id='w'").fetchone() == (1, 'a')
with db:
    db.execute("UPDATE workspaces SET version=2,mutation='d' WHERE id='w' AND version=1")
    assert db.execute(nonce_sql, ('unused', 1000, 'w', 'd')).rowcount == 1
db.execute("INSERT INTO settlements VALUES ('chain:block:1','w','p1')")
try:
    db.execute("INSERT INTO settlements VALUES ('chain:block:1','w','p2')")
except sqlite3.IntegrityError:
    pass
else:
    raise AssertionError('Settlement evidence must be unique')
print('PASS database CAS guards, conditional nonce consumption, replay rollback and settlement evidence uniqueness')
