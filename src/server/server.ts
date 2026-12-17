import { createServer } from 'node:http';
import { createApp } from './app.ts';
import { openDb } from './db.ts';

const port = Number(process.env.PORT ?? 3000);
const db = openDb();

createServer(createApp(db)).listen(port, () => {
  console.log(`Rate Your Officer running on http://localhost:${port}`);
});
