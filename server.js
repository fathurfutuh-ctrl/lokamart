require('dotenv').config();
const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.use(express.json({ limit: '6mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const db = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: +process.env.DB_PORT || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'lokamart',
  waitForConnections: true,
  connectionLimit: 10,
});

// Cek koneksi database saat server dinyalakan
const HINTS = {
  ECONNREFUSED: 'MySQL belum aktif, atau port salah (XAMPP/Laragon: nyalakan MySQL; cek DB_PORT di .env).',
  ER_ACCESS_DENIED_ERROR: 'DB_USER atau DB_PASSWORD di .env salah.',
  ER_BAD_DB_ERROR: 'Database belum dibuat. Jalankan: mysql -u root -p < database/schema.sql',
  ER_NO_SUCH_TABLE: 'Tabel belum ada. Jalankan database/schema.sql (database lama: jalankan migrasi_keuangan.sql dan migrasi_gambar_db.sql).',
  ER_BAD_FIELD_ERROR: 'Kolom belum lengkap. Jalankan migrasi_gambar.sql, migrasi_stok.sql, dan migrasi_pembatalan.sql (masing-masing satu kali, sesuai yang belum pernah dijalankan).',
  ENOTFOUND: 'DB_HOST tidak ditemukan. Untuk komputer sendiri pakai 127.0.0.1.',
};
// Database lama: tambahkan jenis sumber 'stok' secara otomatis (aman diulang setiap server menyala)
db.query("ALTER TABLE transactions MODIFY source ENUM('manual','pesanan','stok') NOT NULL DEFAULT 'manual'")
  .catch((e) => console.error('Gagal memperbarui tabel transactions:', e.message))
  .then(() => db.query('SELECT COUNT(*) FROM users'))
  .then(() => db.query('SELECT avatar FROM users LIMIT 1'))
  .then(() => db.query('SELECT image FROM products LIMIT 1'))
  .then(() => db.query('SELECT stock FROM products LIMIT 1'))
  .then(() => db.query('SELECT 1 FROM transactions LIMIT 1'))
  .then(() => db.query('SELECT cancel_reason FROM orders LIMIT 1'))
  .then(() => db.query('SELECT 1 FROM images LIMIT 1'))
  .then(() => console.log('Database terhubung dan tabel lengkap.'))
  .catch((e) => {
    console.error(`GAGAL terhubung ke database (${e.code}): ${e.message}`);
    console.error('Saran: ' + (HINTS[e.code] || 'Periksa kembali isi file .env.'));
  });

const SECRET = process.env.JWT_SECRET || 'ganti-rahasia-ini';
const SHIPPING = 10000;
const CATEGORIES = ['Makanan', 'Minuman', 'Kerajinan', 'Lainnya'];

// ---------- helper ----------
const wrap = (fn) => (req, res) =>
  fn(req, res).catch((e) => {
    console.error(e);
    res.status(500).json({ error: 'Terjadi kesalahan di server' });
  });

const auth = (role) => (req, res, next) => {
  try {
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    req.user = jwt.verify(token, SECRET);
    if (role && req.user.role !== role) return res.status(403).json({ error: 'Akses ditolak' });
    next();
  } catch {
    res.status(401).json({ error: 'Silakan masuk terlebih dahulu' });
  }
};

const sign = (u) => ({
  token: jwt.sign({ id: u.id, role: u.role }, SECRET, { expiresIn: '7d' }),
  user: { id: u.id, name: u.name, email: u.email, role: u.role, address: u.address || '', avatar: u.avatar || null },
});

// ---------- upload gambar ----------
const cleanImg = (v) => (typeof v === 'string' && /^\/(?:img\/[a-f0-9]{32}|uploads\/[a-f0-9]{32}\.(?:jpg|png|webp))$/.test(v) ? v : null);
const detectExt = (b) =>
  b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpg'
  : b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? 'png'
  : b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' ? 'webp' : null;

const getShop = async (uid) => (await db.query('SELECT * FROM shops WHERE owner_id=?', [uid]))[0][0];

const calcDiscount = async (code, subtotal) => {
  if (!code) return { discount: 0, code: null };
  const [[v]] = await db.query('SELECT * FROM vouchers WHERE code=? AND active=1', [code.toUpperCase()]);
  if (!v || subtotal < v.min_purchase) return { discount: 0, code: null };
  return { discount: v.discount, code: v.code };
};

// ---------- auth ----------
app.post('/api/auth/register', wrap(async (req, res) => {
  const { name, email, password, address = '', role = 'konsumen', shop_name } = req.body;
  if (!name || !email || !password || password.length < 6)
    return res.status(400).json({ error: 'Nama, email, dan kata sandi (minimal 6 karakter) wajib diisi' });
  if (!['konsumen', 'umkm'].includes(role)) return res.status(400).json({ error: 'Peran tidak valid' });
  if (role === 'umkm' && !shop_name) return res.status(400).json({ error: 'Nama warung wajib diisi' });
  const [dup] = await db.query('SELECT id FROM users WHERE email=?', [email]);
  if (dup.length) return res.status(409).json({ error: 'Email sudah terdaftar' });

  const hash = await bcrypt.hash(password, 10);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      'INSERT INTO users(name,email,password_hash,address,role) VALUES(?,?,?,?,?)',
      [name, email, hash, address, role]);
    if (role === 'umkm')
      await conn.query('INSERT INTO shops(owner_id,name,address) VALUES(?,?,?)', [r.insertId, shop_name, address]);
    await conn.commit();
    res.json(sign({ id: r.insertId, name, email, role, address }));
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const { email, password, role } = req.body;
  const [[u]] = await db.query('SELECT * FROM users WHERE email=?', [email]);
  if (!u || !(await bcrypt.compare(password || '', u.password_hash)))
    return res.status(401).json({ error: 'Email atau kata sandi salah' });
  if (role && u.role !== role)
    return res.status(403).json({ error: `Akun ini terdaftar sebagai ${u.role}, bukan ${role}` });
  res.json(sign(u));
}));

app.get('/api/me', auth(), wrap(async (req, res) => {
  const [[u]] = await db.query(
    `SELECT u.id,u.name,u.email,u.role,u.address,u.avatar,s.name AS shop_name,s.address AS shop_address
     FROM users u LEFT JOIN shops s ON s.owner_id=u.id WHERE u.id=?`, [req.user.id]);
  res.json(u);
}));
app.put('/api/me', auth(), wrap(async (req, res) => {
  const b = req.body, clip = (v, n) => String(v).trim().slice(0, n), umkm = req.user.role === 'umkm';
  if (b.name !== undefined && !clip(b.name, 100)) return res.status(400).json({ error: 'Nama tidak boleh kosong' });
  if (umkm && b.shop_name !== undefined && !clip(b.shop_name, 100))
    return res.status(400).json({ error: 'Nama warung tidak boleh kosong' });

  if (b.name !== undefined) await db.query('UPDATE users SET name=? WHERE id=?', [clip(b.name, 100), req.user.id]);
  if (b.address !== undefined) await db.query('UPDATE users SET address=? WHERE id=?', [clip(b.address, 255), req.user.id]);
  const avatar = cleanImg(b.avatar);
  if (avatar) await db.query('UPDATE users SET avatar=? WHERE id=?', [avatar, req.user.id]);
  if (umkm) {
    if (b.shop_name !== undefined) await db.query('UPDATE shops SET name=? WHERE owner_id=?', [clip(b.shop_name, 100), req.user.id]);
    if (b.shop_address !== undefined) await db.query('UPDATE shops SET address=? WHERE owner_id=?', [clip(b.shop_address, 255), req.user.id]);
  }
  const [[u]] = await db.query('SELECT id,name,email,role,address,avatar FROM users WHERE id=?', [req.user.id]);
  res.json({ ok: true, user: u });
}));

const checkPw = async (uid, pw) => {
  const [[u]] = await db.query('SELECT password_hash FROM users WHERE id=?', [uid]);
  return !!u && (await bcrypt.compare(String(pw || ''), u.password_hash));
};

app.put('/api/me/email', auth(), wrap(async (req, res) => {
  const email = String(req.body.email || '').trim();
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return res.status(400).json({ error: 'Format email tidak valid' });
  if (!(await checkPw(req.user.id, req.body.current_password)))
    return res.status(403).json({ error: 'Kata sandi saat ini salah' });
  const [dup] = await db.query('SELECT id FROM users WHERE email=? AND id<>?', [email, req.user.id]);
  if (dup.length) return res.status(409).json({ error: 'Email sudah dipakai akun lain' });
  await db.query('UPDATE users SET email=? WHERE id=?', [email, req.user.id]);
  res.json({ ok: true, email });
}));

app.put('/api/me/password', auth(), wrap(async (req, res) => {
  const { current_password, new_password } = req.body;
  if (!new_password || new_password.length < 6)
    return res.status(400).json({ error: 'Kata sandi baru minimal 6 karakter' });
  if (!(await checkPw(req.user.id, current_password)))
    return res.status(403).json({ error: 'Kata sandi saat ini salah' });
  if (new_password === current_password)
    return res.status(400).json({ error: 'Kata sandi baru harus berbeda dari yang lama' });
  await db.query('UPDATE users SET password_hash=? WHERE id=?', [await bcrypt.hash(new_password, 10), req.user.id]);
  res.json({ ok: true });
}));

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// Gambar disimpan di tabel `images` (database), bukan di folder, supaya tidak hilang
// saat folder proyek diganti, dipindah, atau aplikasi di-deploy ulang.
app.post('/api/upload', auth(), wrap(async (req, res) => {
  const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(req.body.data || '');
  if (!m) return res.status(400).json({ error: 'Gambar harus berformat JPG, PNG, atau WebP' });
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 2 * 1024 * 1024) return res.status(400).json({ error: 'Ukuran gambar maksimal 2 MB' });
  const ext = detectExt(buf);
  if (!ext) return res.status(400).json({ error: 'File bukan gambar yang valid' });
  const id = crypto.randomBytes(16).toString('hex');
  await db.query('INSERT INTO images(id,mime,data,owner_id) VALUES(?,?,?,?)', [id, MIME[ext], buf, req.user.id]);
  res.json({ url: '/img/' + id });
}));

app.get('/img/:id', wrap(async (req, res) => {
  if (!/^[a-f0-9]{32}$/.test(req.params.id)) return res.status(404).end();
  const [[img]] = await db.query('SELECT mime,data FROM images WHERE id=?', [req.params.id]);
  if (!img) return res.status(404).end();
  res.set({ 'Content-Type': img.mime, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
  res.send(img.data);
}));

// ---------- katalog ----------
const PRODUCT_SQL = `SELECT p.id,p.name,p.price,p.category,p.description,p.image,(p.stock>0) AS in_stock,p.shop_id,
  s.name AS shop_name,s.address AS shop_address,s.distance_km,
  (SELECT ROUND(AVG(rating),1) FROM reviews r WHERE r.product_id=p.id) AS rating,
  (SELECT COUNT(*) FROM reviews r WHERE r.product_id=p.id) AS review_count
  FROM products p JOIN shops s ON s.id=p.shop_id WHERE p.active=1`;

app.get('/api/shops', wrap(async (req, res) => {
  const [rows] = await db.query('SELECT id,name,distance_km FROM shops ORDER BY distance_km LIMIT 10');
  res.json(rows);
}));

app.get('/api/vouchers', wrap(async (req, res) => {
  const [rows] = await db.query('SELECT code,discount,min_purchase FROM vouchers WHERE active=1');
  res.json(rows);
}));

app.get('/api/products', wrap(async (req, res) => {
  const { q, category, sort } = req.query;
  let sql = PRODUCT_SQL; const args = [];
  if (q) { sql += ' AND p.name LIKE ?'; args.push(`%${q}%`); }
  if (CATEGORIES.includes(category)) { sql += ' AND p.category=?'; args.push(category); }
  sql += sort === 'price' ? ' ORDER BY p.price ASC' : sort === 'near' ? ' ORDER BY s.distance_km ASC' : ' ORDER BY p.id DESC';
  const [rows] = await db.query(sql, args);
  res.json(rows);
}));

app.get('/api/products/:id', wrap(async (req, res) => {
  const [[p]] = await db.query(PRODUCT_SQL + ' AND p.id=?', [req.params.id]);
  if (!p) return res.status(404).json({ error: 'Produk tidak ditemukan' });
  const [reviews] = await db.query(
    'SELECT u.name,r.rating,r.comment FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.product_id=? ORDER BY r.id DESC LIMIT 5',
    [req.params.id]);
  res.json({ ...p, reviews });
}));

// ---------- favorit ----------
app.get('/api/favorites', auth(), wrap(async (req, res) => {
  const [rows] = await db.query('SELECT product_id FROM favorites WHERE user_id=?', [req.user.id]);
  res.json(rows.map((r) => r.product_id));
}));
app.post('/api/favorites/:pid', auth(), wrap(async (req, res) => {
  const [del] = await db.query('DELETE FROM favorites WHERE user_id=? AND product_id=?', [req.user.id, req.params.pid]);
  if (!del.affectedRows) await db.query('INSERT INTO favorites VALUES(?,?)', [req.user.id, req.params.pid]);
  res.json({ favorite: !del.affectedRows });
}));

// ---------- keranjang ----------
app.get('/api/cart', auth(), wrap(async (req, res) => {
  const [rows] = await db.query(
    `SELECT c.product_id,c.qty,p.name,p.price,p.image,p.stock,p.shop_id,s.name AS shop_name
     FROM cart_items c JOIN products p ON p.id=c.product_id JOIN shops s ON s.id=p.shop_id WHERE c.user_id=?`,
    [req.user.id]);
  res.json(rows);
}));

app.post('/api/cart', auth('konsumen'), wrap(async (req, res) => {
  const { product_id, qty = 1 } = req.body;
  const [[p]] = await db.query('SELECT shop_id,name,stock FROM products WHERE id=? AND active=1', [product_id]);
  if (!p) return res.status(404).json({ error: 'Produk tidak ditemukan' });
  const [other] = await db.query(
    'SELECT 1 FROM cart_items c JOIN products x ON x.id=c.product_id WHERE c.user_id=? AND x.shop_id<>? LIMIT 1',
    [req.user.id, p.shop_id]);
  if (other.length) return res.status(400).json({ error: 'Keranjang hanya untuk satu warung. Selesaikan atau kosongkan dulu.' });
  const [[cur]] = await db.query('SELECT qty FROM cart_items WHERE user_id=? AND product_id=?', [req.user.id, product_id]);
  if ((cur ? cur.qty : 0) + Math.max(1, +qty) > p.stock)
    return res.status(400).json({ error: p.stock > 0 ? `Stok ${p.name} hanya tersisa ${p.stock}` : `${p.name} sedang habis` });
  await db.query(
    'INSERT INTO cart_items(user_id,product_id,qty) VALUES(?,?,?) ON DUPLICATE KEY UPDATE qty=qty+VALUES(qty)',
    [req.user.id, product_id, Math.max(1, +qty)]);
  res.json({ ok: true });
}));

app.put('/api/cart/:pid', auth('konsumen'), wrap(async (req, res) => {
  const qty = +req.body.qty;
  if (qty <= 0) await db.query('DELETE FROM cart_items WHERE user_id=? AND product_id=?', [req.user.id, req.params.pid]);
  else {
    const [[p]] = await db.query('SELECT name,stock FROM products WHERE id=?', [req.params.pid]);
    if (!p || qty > p.stock)
      return res.status(400).json({ error: p ? `Stok ${p.name} hanya tersisa ${p.stock}` : 'Produk tidak ditemukan' });
    await db.query('UPDATE cart_items SET qty=? WHERE user_id=? AND product_id=?', [qty, req.user.id, req.params.pid]);
  }
  res.json({ ok: true });
}));

app.get('/api/vouchers/:code', wrap(async (req, res) => {
  const subtotal = +req.query.subtotal || 0;
  const r = await calcDiscount(req.params.code, subtotal);
  if (!r.code) return res.status(404).json({ error: 'Voucher tidak berlaku' });
  res.json(r);
}));

// ---------- checkout & pesanan ----------
app.post('/api/checkout', auth('konsumen'), wrap(async (req, res) => {
  const method = ['QRIS', 'TUNAI'].includes(req.body.payment_method) ? req.body.payment_method : 'QRIS';
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [items] = await conn.query(
      `SELECT c.product_id,c.qty,p.name,p.price,p.shop_id FROM cart_items c
       JOIN products p ON p.id=c.product_id WHERE c.user_id=?`, [req.user.id]);
    if (!items.length) { await conn.rollback(); return res.status(400).json({ error: 'Keranjang masih kosong' }); }
    const [[u]] = await conn.query('SELECT address FROM users WHERE id=?', [req.user.id]);
    if (!u.address) { await conn.rollback(); return res.status(400).json({ error: 'Isi alamat pengiriman di Profil dulu' }); }

    const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
    const { discount, code } = await calcDiscount(req.body.voucher, subtotal);
    const total = subtotal + SHIPPING - discount;

    const [o] = await conn.query(
      `INSERT INTO orders(user_id,shop_id,subtotal,shipping,discount,total,voucher_code,payment_method,address,status)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      [req.user.id, items[0].shop_id, subtotal, SHIPPING, discount, total, code, method, u.address, method === 'TUNAI' ? 'diproses' : 'menunggu_pembayaran']);
    await conn.query("UPDATE orders SET code=CONCAT('#LM-',LPAD(id,4,'0')) WHERE id=?", [o.insertId]);
    for (const i of items) {
      const [d] = await conn.query('UPDATE products SET stock=stock-? WHERE id=? AND active=1 AND stock>=?', [i.qty, i.product_id, i.qty]);
      if (!d.affectedRows) { await conn.rollback(); return res.status(400).json({ error: `Stok ${i.name} tidak mencukupi. Kurangi jumlah di keranjang.` }); }
      await conn.query('INSERT INTO order_items(order_id,product_id,product_name,price,qty) VALUES(?,?,?,?,?)',
        [o.insertId, i.product_id, i.name, i.price, i.qty]);
    }
    await conn.query('DELETE FROM cart_items WHERE user_id=?', [req.user.id]);
    await conn.commit();
    res.json({ id: o.insertId, total, payment_method: method });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));

const ORDER_SQL = `SELECT o.id,o.code,o.total,o.status,o.payment_method,o.cancel_reason,o.cancelled_by,o.created_at,s.name AS shop_name,
  GROUP_CONCAT(CONCAT(oi.product_name,' x',oi.qty) SEPARATOR ', ') AS items
  FROM orders o JOIN shops s ON s.id=o.shop_id JOIN order_items oi ON oi.order_id=o.id`;

app.get('/api/orders', auth('konsumen'), wrap(async (req, res) => {
  const [rows] = await db.query(ORDER_SQL + ' WHERE o.user_id=? GROUP BY o.id ORDER BY o.id DESC', [req.user.id]);
  res.json(rows);
}));

app.post('/api/orders/:id/pay', auth('konsumen'), wrap(async (req, res) => {
  // Simulasi pembayaran QRIS. Ganti dengan webhook payment gateway (Midtrans/Xendit) untuk produksi.
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      "UPDATE orders SET status='diproses' WHERE id=? AND user_id=? AND status='menunggu_pembayaran'",
      [req.params.id, req.user.id]);
    if (r.affectedRows) await recordOrderMoney(conn, req.params.id); // catat uang masuk/keluar otomatis
    await conn.commit();
    res.json({ ok: !!r.affectedRows });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));

app.post('/api/orders/:id/complete', auth('konsumen'), wrap(async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [r] = await conn.query(
      "UPDATE orders SET status='selesai' WHERE id=? AND user_id=? AND status='dikirim'", [req.params.id, req.user.id]);
    // Tunai: uang baru tercatat saat barang diterima. QRIS sudah tercatat saat bayar (dilewati otomatis).
    if (r.affectedRows) await recordOrderMoney(conn, req.params.id);
    await conn.commit();
    res.json({ ok: !!r.affectedRows });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));

// ---------- dashboard UMKM ----------
function buildAdvice(products) {
  const out = [], sold = products.filter((p) => p.terjual_30 > 0);
  if (sold.length) {
    const top = sold[0];
    out.push({ type: 'top', text: `${top.name} paling laku: ${top.terjual_30} terjual dalam 30 hari. Jadikan produk andalan dan jaga stoknya selalu ada.` });
    for (const p of sold) {
      const perDay = p.terjual_30 / 30, days = p.stock / perDay;
      if (p.stock === 0)
        out.push({ type: 'warn', text: `${p.name} sedang habis padahal terjual ${p.terjual_30} dalam 30 hari. Tambah stok agar tidak kehilangan pembeli.` });
      else if (days < 7) {
        const need = Math.max(1, Math.ceil(perDay * 14) - p.stock);
        out.push({ type: 'warn', text: `Stok ${p.name} tinggal ${p.stock} dan diperkirakan habis dalam ${Math.max(1, Math.ceil(days))} hari. Tambah sekitar ${need} agar cukup untuk 2 minggu.` });
      }
    }
  } else if (products.length) {
    out.push({ type: 'info', text: 'Belum ada penjualan dalam 30 hari terakhir. Lengkapi foto dan deskripsi produk, lalu pakai voucher untuk menarik pembeli pertama.' });
  }
  const idle = products.filter((p) => p.terjual_30 === 0 && p.stock > 0);
  if (idle.length) out.push({ type: 'info', text: `Belum terjual dalam 30 hari: ${idle.slice(0, 3).map((p) => p.name).join(', ')}. Coba perbarui foto, sesuaikan harga, atau tawarkan voucher.` });
  const empty = products.filter((p) => p.terjual_30 === 0 && p.stock === 0);
  if (empty.length) out.push({ type: 'info', text: `Stok kosong sehingga tidak bisa dibeli: ${empty.slice(0, 3).map((p) => p.name).join(', ')}.` });
  return out.slice(0, 6);
}

app.get('/api/shop/dashboard', auth('umkm'), wrap(async (req, res) => {
  const shop = await getShop(req.user.id);
  const [[st]] = await db.query(
    `SELECT COALESCE(SUM(oi.qty),0) AS terjual FROM order_items oi JOIN orders o ON o.id=oi.order_id
     WHERE o.shop_id=? AND o.status NOT IN ('menunggu_pembayaran','dibatalkan')`, [shop.id]);
  const [[inc]] = await db.query("SELECT COUNT(*) AS n FROM orders WHERE shop_id=? AND status='diproses'", [shop.id]);
  const [[rev]] = await db.query(
    "SELECT COALESCE(SUM(subtotal-discount),0) AS pendapatan FROM orders WHERE shop_id=? AND ((payment_method='QRIS' AND status IN ('diproses','dikirim','selesai')) OR (payment_method='TUNAI' AND status='selesai'))",
    [shop.id]);
  const [orders] = await db.query(
    ORDER_SQL + " WHERE o.shop_id=? AND o.status<>'menunggu_pembayaran' GROUP BY o.id ORDER BY o.id DESC LIMIT 20", [shop.id]);
  const [prodRows] = await db.query(
    `SELECT p.id,p.name,p.price,p.category,p.description,p.image,p.stock,
      COALESCE((SELECT SUM(oi.qty) FROM order_items oi JOIN orders o ON o.id=oi.order_id
        WHERE oi.product_id=p.id AND o.status NOT IN ('menunggu_pembayaran','dibatalkan') AND o.created_at >= NOW() - INTERVAL 30 DAY),0) AS terjual_30
     FROM products p WHERE p.shop_id=? AND p.active=1 ORDER BY terjual_30 DESC, p.id`, [shop.id]);
  const products = prodRows.map((p) => ({ ...p, terjual_30: Number(p.terjual_30) }));
  res.json({ shop, terjual: st.terjual, masuk: inc.n, pendapatan: rev.pendapatan, orders, products,
    terlaris: products.filter((p) => p.terjual_30 > 0).slice(0, 3), saran: buildAdvice(products) });
}));

app.post('/api/shop/orders/:id/advance', auth('umkm'), wrap(async (req, res) => {
  const shop = await getShop(req.user.id);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[o]] = await conn.query(
      'SELECT status,payment_method FROM orders WHERE id=? AND shop_id=? FOR UPDATE', [req.params.id, shop.id]);
    // diproses -> dikirim; untuk pesanan TUNAI, dikirim -> selesai (penjual konfirmasi uang tunai diterima)
    const next = !o ? null : o.status === 'diproses' ? 'dikirim'
      : o.status === 'dikirim' && o.payment_method === 'TUNAI' ? 'selesai' : null;
    if (!next) { await conn.rollback(); return res.status(400).json({ error: 'Status pesanan tidak bisa diubah' }); }
    await conn.query('UPDATE orders SET status=? WHERE id=?', [next, req.params.id]);
    if (next === 'selesai') await recordOrderMoney(conn, req.params.id);
    await conn.commit();
    res.json({ ok: true, status: next });
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}));

const parseStock = (v) => (v === undefined || v === null || v === '' ? null : Number.isInteger(+v) && +v >= 0 && +v <= 1000000 ? +v : NaN);
const validProduct = (b) => b.name && Number.isInteger(+b.price) && +b.price > 0 && +b.price <= 100000000 && !Number.isNaN(parseStock(b.stock));

// ---------- stok: setiap pembelian stok otomatis tercatat sebagai uang keluar ----------
// Mengembalikan { total } atau { error }. Harga beli 0 = stok tanpa biaya (tidak dicatat).
function stockCost(qty, unitCost) {
  if (unitCost === undefined || unitCost === null || unitCost === '' || !Number.isInteger(+unitCost) || +unitCost < 0)
    return { error: 'Isi harga beli per unit (isi 0 jika tanpa biaya)' };
  const total = qty * +unitCost;
  if (total > 1000000000) return { error: 'Total pembelian maksimal Rp 1.000.000.000' };
  return { total };
}
async function recordStockPurchase(conn, userId, name, qty, unitCost) {
  if (!(qty * unitCost > 0)) return;
  const desc = `Beli stok ${name}: ${qty} x Rp ${Number(unitCost).toLocaleString('id-ID')}`.slice(0, 255);
  await conn.query(
    "INSERT INTO transactions(user_id,type,amount,category,description,entry_date,source) VALUES(?,'keluar',?,'Pembelian stok',?,CURDATE(),'stok')",
    [userId, qty * unitCost, desc]);
}
// Jalankan perubahan stok dan pencatatan keuangan dalam satu transaksi database
async function inTx(fn) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}

app.post('/api/shop/products', auth('umkm'), wrap(async (req, res) => {
  if (!validProduct(req.body)) return res.status(400).json({ error: 'Periksa nama, harga, dan stok produk' });
  const shop = await getShop(req.user.id);
  const cat = CATEGORIES.includes(req.body.category) ? req.body.category : 'Makanan';
  const stock = parseStock(req.body.stock) ?? 0;
  if (stock > 0) {
    const c = stockCost(stock, req.body.unit_cost);
    if (c.error) return res.status(400).json({ error: c.error });
  }
  await inTx(async (conn) => {
    await conn.query('INSERT INTO products(shop_id,name,price,category,description,image,stock) VALUES(?,?,?,?,?,?,?)',
      [shop.id, req.body.name, +req.body.price, cat, req.body.description || '', cleanImg(req.body.image), stock]);
    await recordStockPurchase(conn, req.user.id, req.body.name, stock, +req.body.unit_cost);
  });
  res.json({ ok: true });
}));

app.put('/api/shop/products/:id', auth('umkm'), wrap(async (req, res) => {
  if (!validProduct(req.body)) return res.status(400).json({ error: 'Periksa nama, harga, dan stok produk' });
  const shop = await getShop(req.user.id);
  const cat = CATEGORIES.includes(req.body.category) ? req.body.category : 'Makanan';
  const stock = parseStock(req.body.stock);
  const out = await inTx(async (conn) => {
    const [[old]] = await conn.query('SELECT stock FROM products WHERE id=? AND shop_id=? FOR UPDATE', [req.params.id, shop.id]);
    if (!old) return { code: 404, error: 'Produk tidak ditemukan' };
    const added = stock === null ? 0 : Math.max(0, stock - old.stock);
    if (added) {
      const c = stockCost(added, req.body.unit_cost);
      if (c.error) return { code: 400, error: c.error };
    }
    await conn.query('UPDATE products SET name=?,price=?,category=?,description=?,image=COALESCE(?,image),stock=COALESCE(?,stock) WHERE id=? AND shop_id=?',
      [req.body.name, +req.body.price, cat, req.body.description || '', cleanImg(req.body.image), stock, req.params.id, shop.id]);
    await recordStockPurchase(conn, req.user.id, req.body.name, added, +req.body.unit_cost);
    return { ok: true };
  });
  if (out.error) return res.status(out.code).json({ error: out.error });
  res.json(out);
}));

app.post('/api/shop/products/:id/stock', auth('umkm'), wrap(async (req, res) => {
  const n = +req.body.add;
  if (!Number.isInteger(n) || n < 1 || n > 100000)
    return res.status(400).json({ error: 'Jumlah tambahan stok harus antara 1 dan 100.000' });
  const c = stockCost(n, req.body.unit_cost);
  if (c.error) return res.status(400).json({ error: c.error });
  const shop = await getShop(req.user.id);
  const out = await inTx(async (conn) => {
    const [[p]] = await conn.query('SELECT name,stock FROM products WHERE id=? AND shop_id=? AND active=1 FOR UPDATE', [req.params.id, shop.id]);
    if (!p) return null;
    const added = Math.min(n, 1000000 - p.stock);
    await conn.query('UPDATE products SET stock=stock+? WHERE id=?', [added, req.params.id]);
    await recordStockPurchase(conn, req.user.id, p.name, added, +req.body.unit_cost);
    return { ok: true, stock: p.stock + added, recorded: added * +req.body.unit_cost };
  });
  if (!out) return res.status(404).json({ error: 'Produk tidak ditemukan' });
  res.json(out);
}));

app.delete('/api/shop/products/:id', auth('umkm'), wrap(async (req, res) => {
  const shop = await getShop(req.user.id);
  await db.query('UPDATE products SET active=0 WHERE id=? AND shop_id=?', [req.params.id, shop.id]);
  res.json({ ok: true });
}));

// ---------- pembatalan pesanan ----------
// Boleh dibatalkan selama belum dikirim. Stok dikembalikan; jika QRIS sudah dibayar,
// dicatat refund (uang masuk untuk pembeli, uang keluar untuk penjual) tanpa menghapus riwayat.
async function cancelOrderTx(orderId, by, who, reason) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[o]] = await conn.query(
      `SELECT o.id,o.code,o.status,o.payment_method,o.user_id,o.total,o.subtotal,o.discount,s.owner_id
       FROM orders o JOIN shops s ON s.id=o.shop_id
       WHERE o.id=? AND ${by === 'konsumen' ? 'o.user_id' : 'o.shop_id'}=? FOR UPDATE`, [orderId, who]);
    if (!o) { await conn.rollback(); return { code: 404, error: 'Pesanan tidak ditemukan' }; }
    if (!['menunggu_pembayaran', 'diproses'].includes(o.status)) {
      await conn.rollback();
      return { code: 400, error: 'Pesanan yang sudah dikirim atau selesai tidak bisa dibatalkan' };
    }
    await conn.query("UPDATE orders SET status='dibatalkan',cancelled_by=?,cancel_reason=? WHERE id=?", [by, reason || null, o.id]);
    const [items] = await conn.query('SELECT product_id,qty FROM order_items WHERE order_id=? AND product_id IS NOT NULL', [o.id]);
    for (const i of items) await conn.query('UPDATE products SET stock=stock+? WHERE id=?', [i.qty, i.product_id]);

    const refunded = o.payment_method === 'QRIS' && o.status === 'diproses'; // QRIS yang sudah dibayar
    if (refunded) {
      const sql = `INSERT IGNORE INTO transactions(user_id,type,amount,category,description,entry_date,source,order_id)
                   VALUES(?,?,?,?,?,CURDATE(),'pesanan',?)`;
      await conn.query(sql, [o.user_id, 'masuk', o.total, 'Refund', `Pembatalan pesanan ${o.code}, dana dikembalikan`, o.id]);
      await conn.query(sql, [o.owner_id, 'keluar', o.subtotal - o.discount, 'Refund', `Pembatalan pesanan ${o.code}, dana dikembalikan ke pembeli`, o.id]);
    }
    await conn.commit();
    return { ok: true, refunded };
  } catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}
const cancelReason = (b) => String((b && b.reason) || '').trim().slice(0, 255);

app.post('/api/orders/:id/cancel', auth('konsumen'), wrap(async (req, res) => {
  const r = await cancelOrderTx(req.params.id, 'konsumen', req.user.id, cancelReason(req.body));
  if (r.error) return res.status(r.code).json({ error: r.error });
  res.json(r);
}));

app.post('/api/shop/orders/:id/cancel', auth('umkm'), wrap(async (req, res) => {
  const shop = await getShop(req.user.id);
  const r = await cancelOrderTx(req.params.id, 'umkm', shop.id, cancelReason(req.body));
  if (r.error) return res.status(r.code).json({ error: r.error });
  res.json(r);
}));

// ---------- keuangan (uang masuk & keluar) ----------
const FIN_CATS = {
  konsumen: {
    masuk: ['Uang saku', 'Gaji', 'Hadiah', 'Lainnya'],
    keluar: ['Belanja', 'Makanan', 'Transport', 'Tagihan', 'Hiburan', 'Lainnya'],
  },
  umkm: {
    masuk: ['Penjualan', 'Modal', 'Lainnya'],
    keluar: ['Pembelian stok', 'Bahan baku', 'Ongkir', 'Operasional', 'Gaji karyawan', 'Peralatan', 'Lainnya'],
  },
};

// Dipanggil saat pembayaran pesanan berhasil: catat uang keluar pembeli & uang masuk penjual
async function recordOrderMoney(conn, orderId) {
  const [[o]] = await conn.query(
    `SELECT o.id,o.code,o.user_id,o.total,o.subtotal,o.discount,o.payment_method,s.owner_id,s.name AS shop_name
     FROM orders o JOIN shops s ON s.id=o.shop_id WHERE o.id=?`, [orderId]);
  const sql = `INSERT IGNORE INTO transactions(user_id,type,amount,category,description,entry_date,source,order_id)
               VALUES(?,?,?,?,?,CURDATE(),'pesanan',?)`;
  await conn.query(sql, [o.user_id, 'keluar', o.total, 'Belanja', `Pesanan ${o.code} di ${o.shop_name} (${o.payment_method === 'TUNAI' ? 'tunai' : 'QRIS'})`, o.id]);
  const [items] = await conn.query('SELECT product_name,qty FROM order_items WHERE order_id=?', [orderId]);
  const sold = items.map((i) => `${i.product_name} x${i.qty}`).join(', ');
  await conn.query(sql, [o.owner_id, 'masuk', o.subtotal - o.discount, 'Penjualan', `Penjualan pesanan ${o.code} (${o.payment_method === 'TUNAI' ? 'tunai' : 'QRIS'}): ${sold}`.slice(0, 255), o.id]);
}

function parseEntry(b, role) {
  const cats = FIN_CATS[role][b.type], amount = +b.amount, date = String(b.entry_date || '');
  if (!cats) return { error: 'Jenis harus uang masuk atau uang keluar' };
  if (!Number.isInteger(amount) || amount < 1 || amount > 1000000000)
    return { error: 'Nominal harus berupa angka bulat antara 1 dan 1.000.000.000' };
  if (!cats.includes(b.category)) return { error: 'Kategori tidak valid' };
  const d = new Date(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(d) || d.toISOString().slice(0, 10) !== date)
    return { error: 'Tanggal tidak valid' };
  return { type: b.type, amount, category: b.category, entry_date: date, description: String(b.description || '').trim().slice(0, 255) };
}

app.get('/api/finance', auth(), wrap(async (req, res) => {
  const uid = req.user.id;
  const [[cur]] = await db.query("SELECT DATE_FORMAT(CURDATE(),'%Y-%m') AS m");
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month || '') ? req.query.month : cur.m;
  const start = month + '-01';
  const type = ['masuk', 'keluar'].includes(req.query.type) ? req.query.type : null;
  const range = 'user_id=? AND entry_date >= ? AND entry_date < DATE_ADD(?, INTERVAL 1 MONTH)';

  const [cat] = await db.query(
    `SELECT type,category,SUM(amount) AS total FROM transactions WHERE ${range} GROUP BY type,category ORDER BY total DESC`,
    [uid, start, start]);
  const [[all]] = await db.query(
    "SELECT COALESCE(SUM(CASE WHEN type='masuk' THEN amount ELSE -amount END),0) AS saldo FROM transactions WHERE user_id=?", [uid]);
  const [entries] = await db.query(
    `SELECT id,type,amount,category,description,DATE_FORMAT(entry_date,'%Y-%m-%d') AS entry_date,source
     FROM transactions WHERE ${range}${type ? ' AND type=?' : ''} ORDER BY entry_date DESC, id DESC LIMIT 200`,
    type ? [uid, start, start, type] : [uid, start, start]);

  const rows = (t) => cat.filter((c) => c.type === t).map((c) => ({ category: c.category, total: Number(c.total) }));
  const sum = (t) => rows(t).reduce((s, c) => s + c.total, 0);
  res.json({
    month,
    summary: { masuk: sum('masuk'), keluar: sum('keluar'), saldo_total: Number(all.saldo) },
    by_category: { masuk: rows('masuk'), keluar: rows('keluar') },
    entries,
    categories: FIN_CATS[req.user.role],
  });
}));

const csvCell = (v) => {
  if (typeof v === 'number') return String(v);
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // cegah formula injection di Excel
  return /[";\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

app.get('/api/finance/export', auth(), wrap(async (req, res) => {
  const m = String(req.query.month || '');
  const byMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
  const where = byMonth ? 'user_id=? AND entry_date >= ? AND entry_date < DATE_ADD(?, INTERVAL 1 MONTH)' : 'user_id=?';
  const args = byMonth ? [req.user.id, m + '-01', m + '-01'] : [req.user.id];
  const [rows] = await db.query(
    `SELECT type,amount,category,description,DATE_FORMAT(entry_date,'%Y-%m-%d') AS tgl,source
     FROM transactions WHERE ${where} ORDER BY entry_date ASC, id ASC LIMIT 50000`, args);
  let masuk = 0, keluar = 0;
  const lines = [['Tanggal', 'Jenis', 'Kategori', 'Keterangan', 'Uang masuk (Rp)', 'Uang keluar (Rp)', 'Sumber']];
  for (const r of rows) {
    const isIn = r.type === 'masuk';
    if (isIn) masuk += r.amount; else keluar += r.amount;
    lines.push([r.tgl, isIn ? 'Uang masuk' : 'Uang keluar', r.category, r.description,
      isIn ? r.amount : '', isIn ? '' : r.amount, r.source === 'pesanan' ? 'Otomatis (pesanan)' : r.source === 'stok' ? 'Otomatis (stok)' : 'Manual']);
  }
  lines.push(['', 'TOTAL', '', '', masuk, keluar, ''], ['', 'SELISIH', '', 'Uang masuk dikurangi uang keluar', masuk - keluar, '', '']);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="keuangan-lokamart-${byMonth ? m : 'semua'}.csv"`);
  res.send('\uFEFF' + lines.map((l) => l.map(csvCell).join(';')).join('\r\n')); // pemisah ; agar terbuka rapi di Excel Indonesia
}));

app.post('/api/finance', auth(), wrap(async (req, res) => {
  const e = parseEntry(req.body, req.user.role);
  if (e.error) return res.status(400).json({ error: e.error });
  await db.query(
    "INSERT INTO transactions(user_id,type,amount,category,description,entry_date,source) VALUES(?,?,?,?,?,?, 'manual')",
    [req.user.id, e.type, e.amount, e.category, e.description, e.entry_date]);
  res.json({ ok: true });
}));

app.put('/api/finance/:id', auth(), wrap(async (req, res) => {
  const e = parseEntry(req.body, req.user.role);
  if (e.error) return res.status(400).json({ error: e.error });
  const [r] = await db.query(
    "UPDATE transactions SET type=?,amount=?,category=?,description=?,entry_date=? WHERE id=? AND user_id=? AND source IN ('manual','stok')",
    [e.type, e.amount, e.category, e.description, e.entry_date, req.params.id, req.user.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Catatan tidak ditemukan atau berasal dari pesanan (tidak bisa diubah)' });
  res.json({ ok: true });
}));

app.delete('/api/finance/:id', auth(), wrap(async (req, res) => {
  const [r] = await db.query("DELETE FROM transactions WHERE id=? AND user_id=? AND source IN ('manual','stok')", [req.params.id, req.user.id]);
  if (!r.affectedRows) return res.status(404).json({ error: 'Catatan tidak ditemukan atau berasal dari pesanan (tidak bisa dihapus)' });
  res.json({ ok: true });
}));

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`LokaMart berjalan di http://localhost:${port}`));
