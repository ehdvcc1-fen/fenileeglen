const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const fs = require("fs");
require("dotenv").config();

const args = Object.fromEntries(process.argv.slice(2).map(x => {
  const i = x.indexOf("="); return [x.slice(0,i).replace(/^--/, ""), x.slice(i+1)];
}));
const username = args.username;
const password = args.password;
if (!username || !password || password.length < 12) {
  console.error("Kullanım: npm run teacher:create -- --username=ogretmen --password='EnAz12Karakter!'");
  process.exit(1);
}
const dbPath = process.env.DB_PATH || "./data/fenileeglen.sqlite";
fs.mkdirSync(require("path").dirname(dbPath), {recursive:true});
const db = new Database(dbPath);
db.exec(`CREATE TABLE IF NOT EXISTS teachers (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`);
const hash = bcrypt.hashSync(password, 12);
try {
  db.prepare("INSERT INTO teachers(username,password_hash) VALUES(?,?)").run(username, hash);
  console.log("Öğretmen hesabı oluşturuldu:", username);
} catch {
  console.error("Bu kullanıcı adı zaten kullanılıyor.");
  process.exitCode = 1;
}
db.close();
