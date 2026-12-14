// Data contoh. Jalankan sekali: npm run seed
require('dotenv').config();
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

(async () => {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1', port: +process.env.DB_PORT || 3306, user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
  });
  const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM users');
  if (n > 0) { console.log('Database sudah berisi data, seed dilewati.'); return db.end(); }

  const hash = await bcrypt.hash('password123', 10);
  const user = async (name, email, role, address) =>
    (await db.query('INSERT INTO users(name,email,password_hash,role,address) VALUES(?,?,?,?,?)',
      [name, email, hash, role, address]))[0].insertId;

  const chera = await user('Chera Shintia', 'chera@lokamart.test', 'konsumen', 'Jl. Mawar No. 12, Pasarkemis');
  const sari = await user('Bu Sari', 'sari@lokamart.test', 'umkm', 'Jl. Melati No. 5');
  const aisyah = await user('Aisyah', 'aisyah@lokamart.test', 'umkm', 'Jl. Kenanga No. 8');

  const shop = async (owner, name, addr, km) =>
    (await db.query('INSERT INTO shops(owner_id,name,address,distance_km) VALUES(?,?,?,?)', [owner, name, addr, km]))[0].insertId;
  const s1 = await shop(sari, 'Warung Bu Sari', 'Jl. Melati No. 5', 1.2);
  const s2 = await shop(aisyah, 'Butik Aisyah', 'Jl. Kenanga No. 8', 2.0);

  const prod = async (shopId, name, price, cat, desc) =>
    (await db.query('INSERT INTO products(shop_id,name,price,category,description,stock) VALUES(?,?,?,?,?,?)',
      [shopId, name, price, cat, desc, 50]))[0].insertId;
  const p1 = await prod(s1, 'Keripik Tempe Renyah', 18000, 'Makanan', 'Keripik tempe buatan rumah, gurih dan renyah, tanpa pengawet.');
  await prod(s1, 'Keripik Pisang', 15000, 'Makanan', 'Pisang kepok iris tipis, manis alami.');
  const p3 = await prod(s2, 'Hijab Voal', 65000, 'Lainnya', 'Hijab voal ringan, jatuh dan nyaman dipakai.');

  await db.query('INSERT INTO reviews(product_id,user_id,rating,comment) VALUES(?,?,?,?),(?,?,?,?)',
    [p1, chera, 5, 'Renyah dan gurih, pengiriman cepat!', p3, chera, 5, 'Bahannya adem, cocok dengan fotonya.']);
  await db.query("INSERT INTO vouchers(code,discount,min_purchase) VALUES('HEMAT10',3000,20000)");
  await db.query(
    `INSERT INTO transactions(user_id,type,amount,category,description,entry_date) VALUES
     (?,'masuk',1000000,'Uang saku','Uang saku bulanan',CURDATE()),
     (?,'masuk',500000,'Modal','Modal awal usaha',CURDATE()),
     (?,'keluar',150000,'Bahan baku','Beli tempe 10 kg dan minyak goreng',CURDATE())`, [chera, sari, sari]);

  console.log('Seed selesai. Semua akun contoh memakai kata sandi: password123');
  db.end();
})().catch((e) => { console.error(e.message); process.exit(1); });
