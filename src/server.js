import { createServer } from 'node:http';
import { openDb } from './db.js';
import { createApp } from './app.js';

const port = Number(process.env.PORT || 3000);
const db = openDb();
createServer(createApp(db)).listen(port, () => {
  console.log(`Rate Your Officer running on http://localhost:${port}`);
});
