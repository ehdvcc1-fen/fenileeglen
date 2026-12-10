require("dotenv").config();
const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const Database = require("better-sqlite3");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false }, maxHttpBufferSize: 1e5 });
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  console.error("Güvenlik için .env dosyasında en az 32 karakterlik JWT_SECRET tanımlayın.");
  process.exit(1);
}
const dbPath = process.env.DB_PATH || "./data/fenileeglen.sqlite";
fs.mkdirSync(path.dirname(path.resolve(dbPath)), {recursive:true});
const db = new Database(dbPath);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS teachers (
 id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS classes (
 id INTEGER PRIMARY KEY, teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
 title TEXT NOT NULL, code TEXT UNIQUE NOT NULL, active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS students (
 id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 nickname TEXT NOT NULL, session_key TEXT NOT NULL, score INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS results (
 id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
 game_id TEXT NOT NULL, points INTEGER NOT NULL, detail TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);
CREATE INDEX IF NOT EXISTS idx_results_class ON results(class_id);

CREATE TABLE IF NOT EXISTS assignments (
 id INTEGER PRIMARY KEY, class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('homework','practice','announcement')),
 title TEXT NOT NULL, body TEXT NOT NULL, questions_json TEXT NOT NULL DEFAULT '[]',
 due_at TEXT, duration_minutes INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS assignment_states (
 id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
 student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
 started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, submitted_at TEXT,
 answers_json TEXT, grade REAL, feedback TEXT,
 UNIQUE(assignment_id,student_id)
);
CREATE INDEX IF NOT EXISTS idx_assignments_class ON assignments(class_id);
CREATE INDEX IF NOT EXISTS idx_assignment_states_student ON assignment_states(student_id);
`);

app.use(helmet({ contentSecurityPolicy: {
  directives: {
    defaultSrc:["'self'"], scriptSrc:["'self'","https://cdn.socket.io"], styleSrc:["'self'","'unsafe-inline'"],
    imgSrc:["'self'","data:"], connectSrc:["'self'","ws:","wss:"], fontSrc:["'self'"], objectSrc:["'none'"],
    baseUri:["'self'"], frameAncestors:["'none'"]
  }
}}));
app.use(express.json({limit:"30kb"}));
app.use(cookieParser());
app.use(express.static(path.join(__dirname,"public")));
const loginLimit = rateLimit({windowMs:15*60*1000, limit:10, standardHeaders:true, legacyHeaders:false});
const joinLimit = rateLimit({windowMs:10*60*1000, limit:30, standardHeaders:true, legacyHeaders:false});

function cleanText(v,max=32){return String(v||"").replace(/[<>]/g,"").replace(/\s+/g," ").trim().slice(0,max)}
function tokenFor(payload){return jwt.sign(payload,JWT_SECRET,{expiresIn:"8h",issuer:"fenileeglen"})}
function auth(req,res,next){
 try {
  const raw=req.cookies.fen_teacher;
  const data=jwt.verify(raw,JWT_SECRET,{issuer:"fenileeglen"});
  if(data.role!=="teacher") throw new Error("role");
  req.teacher=data; next();
 } catch {res.status(401).json({error:"Oturum açmanız gerekiyor."})}
}
function makeCode(){
 for(let i=0;i<20;i++){
  const code=String(100000+crypto.randomInt(900000));
  if(!db.prepare("SELECT 1 FROM classes WHERE code=? AND active=1").get(code)) return code;
 }
 throw new Error("Kod üretilemedi");
}
function classSummary(c){
 const students=db.prepare("SELECT id,nickname,score FROM students WHERE class_id=? ORDER BY score DESC, nickname").all(c.id);
 return {id:c.id,title:c.title,code:c.code,active:!!c.active,students};
}
function getClassByCode(code){return db.prepare("SELECT * FROM classes WHERE code=? AND active=1").get(code)}
function studentAuth(req,res,next){
 try{
  const p=jwt.verify(req.cookies.fen_student,JWT_SECRET,{issuer:"fenileeglen"});
  const st=db.prepare("SELECT id,class_id,nickname,session_key FROM students WHERE id=? AND session_key=?").get(p.id,p.sessionKey);
  if(!st)throw new Error("student");
  req.student=st;next();
 }catch{res.status(401).json({error:"Öğrenci oturumu bulunamadı."})}
}
function teacherOwnsClass(classId,teacherId){
 return db.prepare("SELECT id FROM classes WHERE id=? AND teacher_id=? AND active=1").get(classId,teacherId);
}
function assignmentView(a, studentId){
 const state=db.prepare("SELECT * FROM assignment_states WHERE assignment_id=? AND student_id=?").get(a.id,studentId);
 const started=state?new Date(state.started_at+"Z").getTime():null;
 const deadline=a.due_at?new Date(a.due_at).getTime():null;
 const durationEnd=started&&a.duration_minutes?started+a.duration_minutes*60000:null;
 const ends=[deadline,durationEnd].filter(Boolean);
 return {id:a.id,kind:a.kind,title:a.title,body:a.body,questions:JSON.parse(a.questions_json||"[]"),dueAt:a.due_at,durationMinutes:a.duration_minutes,startedAt:state?.started_at||null,submittedAt:state?.submitted_at||null,answers:state?.answers_json?JSON.parse(state.answers_json):null,grade:state?.grade,feedback:state?.feedback,remainingSeconds:ends.length?Math.max(0,Math.floor((Math.min(...ends)-Date.now())/1000)):null};
}
function emitClass(classId){
 const c=db.prepare("SELECT * FROM classes WHERE id=?").get(classId);
 if(!c)return;
 io.to("class:"+classId).emit("class:update",classSummary(c));
}

app.get("/api/health",(req,res)=>res.json({ok:true,service:"FenİleEğlen",time:new Date().toISOString()}));
app.post("/api/teacher/login",loginLimit,(req,res)=>{
 const username=cleanText(req.body.username,40), password=String(req.body.password||"");
 const t=db.prepare("SELECT * FROM teachers WHERE username=?").get(username);
 if(!t || !bcrypt.compareSync(password,t.password_hash)) return res.status(401).json({error:"Kullanıcı adı veya şifre hatalı."});
 res.cookie("fen_teacher",tokenFor({role:"teacher",id:t.id,username:t.username}),{
  httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"strict",maxAge:8*60*60*1000,path:"/"
 });
 res.json({ok:true,username:t.username});
});
app.post("/api/teacher/logout",(req,res)=>{res.clearCookie("fen_teacher",{path:"/"});res.json({ok:true})});
app.get("/api/teacher/me",auth,(req,res)=>res.json({username:req.teacher.username}));
app.get("/api/teacher/classes",auth,(req,res)=>{
 const rows=db.prepare("SELECT * FROM classes WHERE teacher_id=? ORDER BY id DESC").all(req.teacher.id);
 res.json(rows.map(classSummary));
});

app.post("/api/teacher/classes",auth,(req,res)=>{
 const title=cleanText(req.body.title,40);
 if(title.length<2)return res.status(400).json({error:"Sınıf adı en az 2 karakter olmalı."});
 const code=makeCode();
 const info=db.prepare("INSERT INTO classes(teacher_id,title,code) VALUES(?,?,?)").run(req.teacher.id,title,code);
 const c=db.prepare("SELECT * FROM classes WHERE id=?").get(info.lastInsertRowid);
 res.status(201).json(classSummary(c));
});
app.post("/api/teacher/classes/:id/rotate-code",auth,(req,res)=>{
 const id=Number(req.params.id), c=db.prepare("SELECT * FROM classes WHERE id=? AND teacher_id=?").get(id,req.teacher.id);
 if(!c)return res.status(404).json({error:"Sınıf bulunamadı."});
 const code=makeCode();db.prepare("UPDATE classes SET code=? WHERE id=?").run(code,id);
 io.to("class:"+id).emit("class:closed",{message:"Sınıf kodu öğretmen tarafından yenilendi. Yeni kodu isteyin."});
 res.json({code});
});
app.post("/api/teacher/classes/:id/close",auth,(req,res)=>{
 const id=Number(req.params.id), c=db.prepare("SELECT * FROM classes WHERE id=? AND teacher_id=?").get(id,req.teacher.id);
 if(!c)return res.status(404).json({error:"Sınıf bulunamadı."});
 db.prepare("UPDATE classes SET active=0 WHERE id=?").run(id);
 io.to("class:"+id).emit("class:closed",{message:"Öğretmen sınıf oturumunu kapattı."});
 res.json({ok:true});
});
app.get("/api/teacher/classes/:id/results",auth,(req,res)=>{
 const id=Number(req.params.id), c=db.prepare("SELECT id FROM classes WHERE id=? AND teacher_id=?").get(id,req.teacher.id);
 if(!c)return res.status(404).json({error:"Sınıf bulunamadı."});
 const rows=db.prepare(`SELECT s.nickname,r.game_id,r.points,r.created_at FROM results r
 JOIN students s ON s.id=r.student_id WHERE r.class_id=? ORDER BY r.id DESC LIMIT 200`).all(id);
 res.json(rows);
});
// Öğretmen: ödev, alıştırma ve duyuru yönetimi
app.get("/api/teacher/classes/:id/assignments",auth,(req,res)=>{
 const id=Number(req.params.id);
 if(!db.prepare("SELECT id FROM classes WHERE id=? AND teacher_id=?").get(id,req.teacher.id))return res.status(404).json({error:"Sınıf bulunamadı."});
 const rows=db.prepare("SELECT * FROM assignments WHERE class_id=? ORDER BY id DESC").all(id);
 res.json(rows.map(a=>({...a,questions:JSON.parse(a.questions_json||"[]"),submissions:db.prepare("SELECT COUNT(*) n FROM assignment_states WHERE assignment_id=? AND submitted_at IS NOT NULL").get(a.id).n,students:db.prepare("SELECT COUNT(*) n FROM students WHERE class_id=?").get(id).n})));
});
app.post("/api/teacher/classes/:id/assignments",auth,(req,res)=>{
 const classId=Number(req.params.id);
 if(!teacherOwnsClass(classId,req.teacher.id))return res.status(404).json({error:"Aktif sınıf bulunamadı."});
 const kind=["homework","practice","announcement"].includes(req.body.kind)?req.body.kind:"homework";
 const title=cleanText(req.body.title,100), body=cleanText(req.body.body,2000);
 const questions=Array.isArray(req.body.questions)?req.body.questions.map(q=>cleanText(q,300)).filter(Boolean).slice(0,10):[];
 const dueAt=req.body.dueAt?new Date(req.body.dueAt):null;
 let duration=null;
 if(req.body.durationMinutes!==undefined&&req.body.durationMinutes!==null&&String(req.body.durationMinutes).trim()!==""){
  const n=Number(req.body.durationMinutes);
  if(!Number.isFinite(n)||n<1)return res.status(400).json({error:"Süre en az 1 dakika olmalı."});
  duration=Math.min(480,Math.floor(n));
 }
 if(title.length<2||body.length<2)return res.status(400).json({error:"Başlık ve açıklama en az 2 karakter olmalı."});
 if(dueAt&&Number.isNaN(dueAt.getTime()))return res.status(400).json({error:"Son teslim tarihi geçersiz."});
 if(kind!=="announcement"&&!questions.length)return res.status(400).json({error:"Ödev veya alıştırma için en az bir soru yazın."});
 const info=db.prepare("INSERT INTO assignments(class_id,teacher_id,kind,title,body,questions_json,due_at,duration_minutes) VALUES(?,?,?,?,?,?,?,?)")
 .run(classId,req.teacher.id,kind,title,body,JSON.stringify(questions),dueAt?dueAt.toISOString():null,kind==="announcement"?null:duration);
 io.to("class:"+classId).emit("class:notice",{title,kind});
 res.status(201).json({id:Number(info.lastInsertRowid),title,kind});
});
app.get("/api/teacher/assignments/:id/submissions",auth,(req,res)=>{
 const a=db.prepare("SELECT a.* FROM assignments a JOIN classes c ON c.id=a.class_id WHERE a.id=? AND c.teacher_id=?").get(Number(req.params.id),req.teacher.id);
 if(!a)return res.status(404).json({error:"İçerik bulunamadı."});
 const rows=db.prepare(`SELECT st.id stateId,st.started_at,st.submitted_at,st.answers_json,st.grade,st.feedback,s.nickname
 FROM assignment_states st JOIN students s ON s.id=st.student_id WHERE st.assignment_id=? ORDER BY st.submitted_at DESC, s.nickname`).all(a.id);
 res.json(rows.map(r=>({...r,answers:r.answers_json?JSON.parse(r.answers_json):null})));
});
app.post("/api/teacher/submissions/:id/review",auth,(req,res)=>{
 const state=db.prepare(`SELECT st.id, a.teacher_id FROM assignment_states st JOIN assignments a ON a.id=st.assignment_id WHERE st.id=?`).get(Number(req.params.id));
 if(!state||state.teacher_id!==req.teacher.id)return res.status(404).json({error:"Teslim bulunamadı."});
 const grade=req.body.grade===""||req.body.grade==null?null:Math.max(0,Math.min(100,Number(req.body.grade)));
 const feedback=cleanText(req.body.feedback,1000);
 if(grade!==null&&!Number.isFinite(grade))return res.status(400).json({error:"Not 0-100 arasında olmalı."});
 db.prepare("UPDATE assignment_states SET grade=?,feedback=? WHERE id=?").run(grade,feedback,state.id);
 res.json({ok:true});
});
app.get("/api/student/assignments",studentAuth,(req,res)=>{
 const rows=db.prepare("SELECT * FROM assignments WHERE class_id=? ORDER BY id DESC").all(req.student.class_id);
 const result=rows.map(a=>assignmentView(a,req.student.id));
 res.json(result);
});
app.post("/api/student/assignments/:id/start",studentAuth,(req,res)=>{
 const a=db.prepare("SELECT * FROM assignments WHERE id=? AND class_id=?").get(Number(req.params.id),req.student.class_id);
 if(!a||a.kind==="announcement")return res.status(404).json({error:"Ödev bulunamadı."});
 if(a.due_at&&Date.now()>new Date(a.due_at).getTime())return res.status(410).json({error:"Son teslim tarihi geçmiş."});
 db.prepare("INSERT OR IGNORE INTO assignment_states(assignment_id,student_id) VALUES(?,?)").run(a.id,req.student.id);
 res.json({ok:true});
});
app.post("/api/student/assignments/:id/submit",studentAuth,(req,res)=>{
 const a=db.prepare("SELECT * FROM assignments WHERE id=? AND class_id=?").get(Number(req.params.id),req.student.class_id);
 if(!a||a.kind==="announcement")return res.status(404).json({error:"Ödev bulunamadı."});
 const state=db.prepare("SELECT * FROM assignment_states WHERE assignment_id=? AND student_id=?").get(a.id,req.student.id);
 if(!state)return res.status(400).json({error:"Ödev açılırken hata oluştu. Sayfayı yenileyin."});
 if(state.submitted_at)return res.status(409).json({error:"Bu çalışma zaten teslim edildi."});
 const view=assignmentView(a,req.student.id);
 if(view.remainingSeconds!==null&&view.remainingSeconds<=0)return res.status(410).json({error:"Ödevin süresi doldu; artık teslim alınamıyor."});
 const answers=Array.isArray(req.body.answers)?req.body.answers.map(x=>cleanText(x,2000)).slice(0,10):[];
 const questions=JSON.parse(a.questions_json||"[]");
 if(answers.length!==questions.length||answers.some(x=>!x))return res.status(400).json({error:"Lütfen bütün soruları cevaplayın."});
 db.prepare("UPDATE assignment_states SET submitted_at=CURRENT_TIMESTAMP,answers_json=? WHERE id=?").run(JSON.stringify(answers),state.id);
 res.json({ok:true,message:"Çalışman öğretmenine gönderildi."});
});
app.post("/api/student/join",joinLimit,(req,res)=>{
 const code=cleanText(req.body.code,6), nickname=cleanText(req.body.nickname,20);
 if(!/^\d{6}$/.test(code))return res.status(400).json({error:"6 haneli sınıf kodunu girin."});
 if(nickname.length<2)return res.status(400).json({error:"Takma ad en az 2 karakter olmalı."});
 const c=getClassByCode(code);if(!c)return res.status(404).json({error:"Sınıf kodu bulunamadı veya oturum kapalı."});
 const sessionKey=crypto.randomBytes(24).toString("hex");
 const info=db.prepare("INSERT INTO students(class_id,nickname,session_key) VALUES(?,?,?)").run(c.id,nickname,sessionKey);
 const student={id:Number(info.lastInsertRowid),classId:c.id,nickname,sessionKey};
 res.cookie("fen_student",tokenFor({role:"student",...student}),{
  httpOnly:true,secure:process.env.NODE_ENV==="production",sameSite:"strict",maxAge:8*60*60*1000,path:"/"
 });
 emitClass(c.id);
 res.status(201).json({ok:true,student:{id:student.id,nickname},class:{id:c.id,title:c.title}});
});
app.post("/api/student/score",(req,res)=>{
 let p;try{p=jwt.verify(req.cookies.fen_student,JWT_SECRET,{issuer:"fenileeglen"})}catch{return res.status(401).json({error:"Öğrenci oturumu bulunamadı."})}
 const points=Math.max(0,Math.min(100,Math.floor(Number(req.body.points)||0)));
 const gameId=cleanText(req.body.gameId,40), detail=cleanText(req.body.detail,120);
 if(!gameId)return res.status(400).json({error:"Oyun bilgisi eksik."});
 const s=db.prepare("SELECT * FROM students WHERE id=? AND session_key=? AND class_id=?").get(p.id,p.sessionKey,p.classId);
 if(!s)return res.status(401).json({error:"Öğrenci oturumu geçersiz."});
 db.prepare("UPDATE students SET score=score+? WHERE id=?").run(points,s.id);
 db.prepare("INSERT INTO results(class_id,student_id,game_id,points,detail) VALUES(?,?,?,?,?)").run(s.class_id,s.id,gameId,points,detail);
 emitClass(s.class_id);res.json({ok:true,score:s.score+points});
});
app.post("/api/student/leave",(req,res)=>{res.clearCookie("fen_student",{path:"/"});res.json({ok:true})});

io.use((socket,next)=>{
 try{
  const cookies=Object.fromEntries((socket.handshake.headers.cookie||"").split(";").map(x=>x.trim().split(/=(.*)/s).slice(0,2)));
  const raw=cookies.fen_teacher||cookies.fen_student;
  const p=jwt.verify(raw,JWT_SECRET,{issuer:"fenileeglen"});
  if(p.role==="teacher")socket.user={role:"teacher",id:p.id};
  else if(p.role==="student"){
   const s=db.prepare("SELECT id,class_id,nickname,session_key FROM students WHERE id=? AND session_key=?").get(p.id,p.sessionKey);
   if(!s)throw new Error("student");
   socket.user={role:"student",id:s.id,classId:s.class_id,nickname:s.nickname};
  }else throw new Error("role");
  next();
 }catch{next(new Error("Yetkisiz bağlantı"))}
});
io.on("connection",socket=>{
 socket.on("class:watch",id=>{
  if(socket.user.role!=="teacher")return;
  const c=db.prepare("SELECT id FROM classes WHERE id=? AND teacher_id=? AND active=1").get(Number(id),socket.user.id);
  if(c){socket.join("class:"+c.id);emitClass(c.id)}
 });
 socket.on("student:watch",()=>{
  if(socket.user.role!=="student")return;
  const c=db.prepare("SELECT id,active FROM classes WHERE id=?").get(socket.user.classId);
  if(c&&c.active){socket.join("class:"+c.id);emitClass(c.id)}
 });
 socket.on("teacher:game",data=>{
  if(socket.user.role!=="teacher")return;
  const id=Number(data&&data.classId), c=db.prepare("SELECT id FROM classes WHERE id=? AND teacher_id=? AND active=1").get(id,socket.user.id);
  if(!c)return;
  const gameId=cleanText(data.gameId,40);
  io.to("class:"+id).emit("game:start",{gameId,startedAt:Date.now()});
 });
});
const isProduction=process.env.NODE_ENV==="production";
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
server.listen(PORT,()=>console.log(`FenİleEğlen hazır: ${process.env.BASE_URL||`http://localhost:${PORT}`}`));
