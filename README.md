# Our budget

Shared budget for two: income-based cost splitting, cost tracking, who owes who, and savings goals.
Node 24+, no dependencies. Data lives in `data/budget.db` (SQLite, gitignored).

- `npm run set-password`: set the shared password, then restart. This signs everyone out.
- `npm start`: http://localhost:3011 (`PORT`, `DATA_DIR`; set `SECURE_COOKIE=1` behind HTTPS)
- `npm test`

Live at budget.connermccarthy.com: PM2 process `budget` behind nginx.
