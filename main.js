import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, createUserWithEmailAndPassword, onAuthStateChanged,
  signOut, GoogleAuthProvider, signInWithPopup, sendPasswordResetEmail, deleteUser
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, query, orderBy, limit, where,
  writeBatch, updateDoc, addDoc, increment, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDCegRtUMSNTtNeDsFt8AbY3h5oxzIujdw",
  authDomain: "superime-miners.firebaseapp.com",
  projectId: "superime-miners",
  storageBucket: "superime-miners.appspot.com",
  messagingSenderId: "57805313400",
  appId: "G-N3F9VECF1H" // NOTE: this looks like a measurementId; copy the real appId (1:...:web:...) from Firebase console
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

// UI-only check. Real enforcement is in firestore.rules (keep both emails identical).
const ADMIN_EMAIL = "vedantpro36@gmail.com";
const MINE_COOLDOWN_MS = 5500;      // rules require > 5s between rewards
const DIFFICULTY = "000";
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let isMining = false;

function notify(msg) {
  const t = document.createElement("div");
  t.textContent = msg;
  t.style.cssText = "position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#333;color:#fff;padding:10px 20px;border-radius:6px;z-index:9999";
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3000);
}
const fail = (err) => { console.error(err); notify("❌ " + (err?.message || err)); };

// ---------- auth ----------
async function createProfile(user, username) {
  if (!USERNAME_RE.test(username)) throw new Error("Username must be 3-20 letters, numbers or _");
  const lower = username.toLowerCase();
  const batch = writeBatch(db);
  batch.set(doc(db, "usernames", lower), { uid: user.uid });
  batch.set(doc(db, "miners", user.uid), {
    username, usernameLower: lower, balance: 0,
    lastMineAt: serverTimestamp(), createdAt: serverTimestamp()
  });
  try { await batch.commit(); }
  catch (e) { throw new Error("Username is taken or invalid"); }
}

async function signup() {
  const username = $("signupUsername").value.trim();
  const email = $("signupEmail").value.trim();
  const password = $("signupPassword").value;
  if (!USERNAME_RE.test(username)) return notify("❌ Username: 3-20 letters, numbers or _");
  let cred;
  try {
    cred = await createUserWithEmailAndPassword(auth, email, password);
    await createProfile(cred.user, username);
    notify("✅ Account created!");
  } catch (err) {
    if (cred) await deleteUser(cred.user).catch(() => {}); // don't leave a profile-less account behind
    fail(err);
  }
}

async function login() {
  try {
    await signInWithEmailAndPassword(auth, $("loginUsername").value.trim(), $("loginPassword").value);
  } catch (err) { fail(err); }
}

function googleLogin() {
  signInWithPopup(auth, new GoogleAuthProvider()).catch(fail);
}

async function ensureProfile(user) {
  const snap = await getDoc(doc(db, "miners", user.uid));
  if (snap.exists()) return snap.data();
  // first Google login: pick a username
  for (let i = 0; i < 3; i++) {
    const name = prompt("Choose a username (3-20 letters, numbers or _):");
    if (!name) break;
    try { await createProfile(user, name.trim()); return (await getDoc(doc(db, "miners", user.uid))).data(); }
    catch (e) { notify("❌ " + e.message); }
  }
  await signOut(auth);
  return null;
}

async function resetPassword() {
  const email = prompt("Enter your email to reset password:");
  if (!email) return;
  try { await sendPasswordResetEmail(auth, email.trim()); notify("📧 Password reset email sent."); }
  catch (err) { fail(err); }
}

// ---------- wallet ----------
async function getMiner(uid) {
  const s = await getDoc(doc(db, "miners", uid));
  return s.exists() ? s.data() : null;
}

async function showBalance() {
  const me = auth.currentUser && await getMiner(auth.currentUser.uid);
  if (me) $("balanceDisplay").textContent = `💰 Balance: ${me.balance || 0} coins`;
}

async function loadLeaderboard() {
  const el = $("leaderboard");
  const snap = await getDocs(query(collection(db, "miners"), orderBy("balance", "desc"), limit(5)));
  let text = "🏆 Leaderboard:\n";
  let rank = 1;
  snap.forEach((d) => { const m = d.data(); text += `${rank++}. ${m.username || "Unknown"} - ${m.balance || 0} coins\n`; });
  el.textContent = text;
}

// ---------- mining ----------
async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function startMining() {
  if (isMining || !auth.currentUser) return;
  isMining = true;
  const out = $("output"), bar = $("progressBar"), uid = auth.currentUser.uid;
  try {
    while (isMining) {
      const me = await getMiner(uid);
      if (!me) throw new Error("Profile not found");
      if (me.banned) throw new Error("This account is banned");
      // challenge changes every block, so each block needs fresh work
      const challenge = `${uid}:${me.lastMineAt?.toMillis?.() ?? 0}`;
      out.textContent = "Mining...\n";
      const t0 = performance.now();
      let nonce = 0, hash;
      while (isMining) {
        hash = await sha256Hex(`${challenge}:${nonce}`);
        if (hash.startsWith(DIFFICULTY)) break;
        nonce++;
        if (nonce % 1000 === 0) { bar.style.width = `${(nonce / 20000) % 100}%`; await sleep(0); }
      }
      if (!isMining) break;
      const points = Math.max(10, 1000 - Math.floor(nonce / 100));
      try {
        await updateDoc(doc(db, "miners", uid), { balance: increment(points), lastMineAt: serverTimestamp() });
      } catch (e) { out.textContent += "⚠️ Reward rejected (too fast or banned).\n"; await sleep(MINE_COOLDOWN_MS); continue; }
      out.textContent += `✅ Block mined!\nHash: ${hash}\nNonce: ${nonce}\nTime: ${((performance.now() - t0) / 1000).toFixed(2)}s\n+${points} coins\n`;
      bar.style.width = "100%";
      await Promise.all([showBalance(), loadLeaderboard()]);
      for (let w = 0; w < MINE_COOLDOWN_MS && isMining; w += 250) await sleep(250);
    }
  } catch (err) { fail(err); }
  isMining = false;
}

function stopMining() {
  if (!isMining) return;
  isMining = false;
  $("output").textContent += "\n🛑 Mining stopped.";
}

// ---------- transfers ----------
async function sendCoins(e) {
  e.preventDefault();
  const user = auth.currentUser;
  const toName = $("transferTo").value.trim().toLowerCase();
  const amount = Number.parseInt($("transferAmount").value, 10);
  if (!user || !toName || !Number.isSafeInteger(amount) || amount <= 0) return notify("❌ Invalid input");

  try {
    const me = await getMiner(user.uid);
    if (!me) return notify("❌ Sender account not found");
    if (me.banned) return notify("❌ Account banned");
    if (toName === me.usernameLower) return notify("❌ Cannot transfer coins to yourself");
    if ((me.balance || 0) < amount) return notify("❌ Insufficient balance");

    const nameSnap = await getDoc(doc(db, "usernames", toName));
    if (!nameSnap.exists()) return notify("❌ Recipient not found");
    const toUid = nameSnap.data().uid;
    const toMiner = await getMiner(toUid);
    if (!toMiner) return notify("❌ Recipient not found");

    const txRef = doc(collection(db, "transactions")); // id known up front so the rules can link the 3 writes
    const batch = writeBatch(db);
    batch.update(doc(db, "miners", user.uid), { balance: increment(-amount), lastTx: txRef.id });
    batch.update(doc(db, "miners", toUid), { balance: increment(amount), lastCredit: txRef.id });
    batch.set(txRef, {
      from: user.uid, to: toUid, fromName: me.username, toName: toMiner.username,
      amount, participants: [user.uid, toUid], timestamp: serverTimestamp()
    });
    await batch.commit();

    notify("✅ Transfer complete");
    e.target.reset();
    await Promise.all([showBalance(), loadLeaderboard(), loadTransactions()]);
  } catch (err) { fail(err); }
}

async function loadTransactions() {
  const list = $("transactionHistory");
  const user = auth.currentUser;
  if (!user) return;
  list.textContent = "";
  try {
    const snap = await getDocs(query(
      collection(db, "transactions"),
      where("participants", "array-contains", user.uid),
      orderBy("timestamp", "desc"), limit(10)
    )); // first run: Firestore error includes a link to create the composite index
    if (snap.empty) { list.textContent = "No transactions yet."; return; }
    snap.forEach((d) => {
      const t = d.data();
      const li = document.createElement("li");
      li.textContent = `🕓 ${t.timestamp?.toDate().toLocaleString() ?? "pending"}: ${t.fromName} ➡️ ${t.toName} — ${t.amount} coins`;
      list.appendChild(li);
    });
  } catch (err) { list.textContent = "Could not load transactions."; console.error(err); }
}

// ---------- admin ----------
async function banUser() {
  if (auth.currentUser?.email !== ADMIN_EMAIL) return notify("🔐 Admins only");
  const name = $("banUsername").value.trim().toLowerCase();
  if (!name) return notify("❌ Enter a username");
  try {
    const n = await getDoc(doc(db, "usernames", name));
    if (!n.exists()) return notify("❌ User not found");
    await updateDoc(doc(db, "miners", n.data().uid), { banned: true });
    $("banUsername").value = "";
    notify("🚫 User banned");
  } catch (err) { fail(err); }
}

async function loadComplaints() {
  const box = $("complaintList");
  box.textContent = "Loading complaints...";
  try {
    const snap = await getDocs(query(collection(db, "complaints"), orderBy("timestamp", "desc"), limit(50)));
    box.textContent = "";
    snap.forEach((d) => {
      const c = d.data();
      const item = document.createElement("div");
      item.style.cssText = "border-bottom:1px solid #555;padding:5px 0";
      const who = document.createElement("strong"); who.textContent = c.email;
      const msg = document.createElement("div"); msg.textContent = c.complaint;
      const when = document.createElement("small"); when.textContent = c.timestamp?.toDate().toLocaleString() ?? "";
      item.append(who, msg, when);
      box.appendChild(item);
    });
    if (!box.children.length) box.textContent = "No complaints.";
  } catch (err) { box.textContent = "Could not load complaints."; console.error(err); }
}

async function submitComplaint() {
  const ta = $("complaintText"), user = auth.currentUser;
  const complaint = ta.value.trim();
  if (!user || !complaint) return notify("❌ Please enter a complaint.");
  if (complaint.length > 1000) return notify("❌ Max 1000 characters.");
  try {
    await addDoc(collection(db, "complaints"), { uid: user.uid, email: user.email, complaint, timestamp: serverTimestamp() });
    ta.value = "";
    $("complaintPopup").style.display = "none";
    notify("📨 Complaint submitted.");
  } catch (err) { fail(err); }
}

// ---------- wiring ----------
$("signupBtn").addEventListener("click", signup);
$("loginBtn").addEventListener("click", login);
$("googleLoginBtn").addEventListener("click", googleLogin);
$("logoutBtn").addEventListener("click", () => { stopMining(); signOut(auth).then(() => notify("🔒 Logged out.")); });
$("startMiningBtn").addEventListener("click", startMining);
$("stopMiningBtn").addEventListener("click", stopMining);
$("transferForm").addEventListener("submit", sendCoins);
$("resetPasswordBtn").addEventListener("click", resetPassword);
$("banUserBtn").addEventListener("click", banUser);
$("submitComplaint").addEventListener("click", submitComplaint);
$("complaintBtn").addEventListener("click", () => { $("complaintPopup").style.display = "block"; });

onAuthStateChanged(auth, async (user) => {
  const isAdmin = !!user && user.email === ADMIN_EMAIL;
  $("authSection").style.display = user ? "none" : "block";
  $("miningSection").style.display = user ? "block" : "none";
  $("adminPanel").style.display = isAdmin ? "block" : "none";
  if (!user) { isMining = false; return; }

  const me = await ensureProfile(user);
  if (!me) return;
  $("welcomeUser").textContent = `👋 Welcome, ${me.username}${me.banned ? " (banned)" : ""}`;
  await Promise.all([showBalance(), loadLeaderboard(), loadTransactions()]);
  if (isAdmin) loadComplaints();
});
