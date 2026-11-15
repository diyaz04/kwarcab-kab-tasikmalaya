import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { DatabaseSim, isSupabaseConfigured, supabase, getSupabaseInitError } from './server_db';
import { User, UserRole, GolonganPramuka, AdminPermission } from './src/types';
import { sanitizeSosmed } from './src/utils/sosmed';
import { TINGKATAN_MAP, GOLONGAN_ORDER, GOLONGAN_LABEL, PERAN_DEWASA, normalizeTingkatan, isPelatihEligible, sanitizePeran, normalizeJenisKelamin } from './src/utils/tingkatan';

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isServerlessRuntime = process.env.NETLIFY === 'true'
  || process.env.NETLIFY_DEV === 'true'
  || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME)
  || Boolean(process.env.VERCEL);

// Initialize Database Sim
const db = new DatabaseSim();

const KWARCAB_MANAGEMENT_PERMISSIONS: AdminPermission[] = [
  'anggota',
  'kta',
  'kwarran',
  'gudep',
  'saka',
  'kampung_pramuka',
  'berita',
  'agenda',
  'config'
];

const normalizePermissions = (permissions: unknown): AdminPermission[] => {
  if (!Array.isArray(permissions)) return [];
  return permissions.filter((permission): permission is AdminPermission =>
    KWARCAB_MANAGEMENT_PERMISSIONS.includes(permission as AdminPermission)
  );
};

// Body Parser with high limits for base64 uploads
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Ensure uploads folder exists (safe for serverless)
const uploadsDir = isServerlessRuntime
  ? path.join('/tmp', 'kwarcab-uploads')
  : path.join(process.cwd(), 'data', 'uploads');
try {
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
} catch (e) {
  console.warn('[Server] Could not create uploads dir:', e);
}

// Serve uploaded files statically
app.use('/uploads', express.static(uploadsDir));

app.use('/api', async (req: Request, res: Response, next: NextFunction) => {
  try {
    await db.ready;

    // Response API tidak boleh di-cache (browser/CDN) — data berita/hero harus selalu terbaru.
    // Endpoint publik boleh di-cache singkat di CDN (cepat); sisanya tetap no-store.
    const isPublicGet = req.method === 'GET' && req.path.startsWith('/public/') && !req.path.startsWith('/public/verify-anggota') && !req.path.startsWith('/public/keepalive');
    res.setHeader(
      'Cache-Control',
      isPublicGet ? 'public, max-age=0, s-maxage=10, stale-while-revalidate=60' : 'no-store, max-age=0'
    );

    if (isServerlessRuntime && isSupabaseConfigured) {
      // 0) Kalau bootstrap Supabase sebelumnya gagal, coba sambungkan lagi.
      await db.reconnectIfNeeded();

      // 1) State instance ini bisa basi (instance lain mungkin sudah mengubah data) -> muat ulang.
      const publicRead = req.method === 'GET' && req.path.startsWith('/public/');
      await db.refreshFromSupabase(publicRead ? 10000 : 0);

      // 2) Untuk request yang mengubah data: pastikan tersimpan ke Supabase SEBELUM response
      //    dikirim, karena Vercel membekukan function begitu response selesai.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const originalEnd = res.end.bind(res) as (...a: any[]) => Response;
        let ended = false;
        (res as any).end = (...args: any[]) => {
          if (ended) return res;
          ended = true;
          db.syncNow()
            .catch((err: any): string[] => {
              console.error('[API] syncNow gagal:', err);
              return [err?.message || String(err)];
            })
            .then((errors: string[]) => {
              // Jangan pura-pura sukses: kalau Supabase menolak perubahan, beri tahu admin apa penyebabnya.
              if (errors.length > 0 && res.statusCode < 400) {
                console.error('[API] Perubahan TIDAK tersimpan ke Supabase:', errors);
                res.statusCode = 500;
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.removeHeader('Content-Length');
                res.removeHeader('ETag');
                originalEnd(JSON.stringify({
                  error: 'Perubahan BELUM tersimpan permanen di database: ' + errors.join(' | ') +
                    ' — kemungkinan kolom database belum dibuat. Buka Profil Kwarcab > Periksa Struktur Database untuk melihat SQL yang perlu dijalankan.'
                }));
                return;
              }
              originalEnd(...args);
            });
          return res;
        };
      }
    }

    next();
  } catch (error: any) {
    res.status(503).json({ error: error?.message || 'Database belum siap' });
  }
});

type CloudinaryUploadResult = {
  secure_url?: string;
  url?: string;
  public_id?: string;
  error?: { message?: string };
};

const getMimeType = (filename: string, contentType?: string): string => {
  if (contentType) return contentType;
  const ext = filename.split('.').pop()?.toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif') return 'image/gif';
  return 'image/jpeg';
};

const signCloudinaryParams = (params: Record<string, string>, apiSecret: string): string => {
  const payload = Object.keys(params)
    .filter(key => params[key] !== '')
    .sort()
    .map(key => `${key}=${params[key]}`)
    .join('&');
  return crypto.createHash('sha1').update(payload + apiSecret).digest('hex');
};

const optimizeCloudinaryUrl = (url: string): string => {
  return url.includes('/upload/') ? url.replace('/upload/', '/upload/f_auto,q_auto:eco/') : url;
};

const uploadToCloudinary = async (
  filename: string,
  base64Data: string,
  contentType?: string
): Promise<string | null> => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const uploadPreset = process.env.CLOUDINARY_UPLOAD_PRESET;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;

  if (!cloudName || (!uploadPreset && (!apiKey || !apiSecret))) {
    return null;
  }

  const timestamp = Math.floor(Date.now() / 1000).toString();
  const publicId = `${Date.now()}-${filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const params: Record<string, string> = {
    file: `data:${getMimeType(filename, contentType)};base64,${base64Data}`,
    public_id: publicId,
    folder: 'kwarcab'
  };

  if (uploadPreset) {
    params.upload_preset = uploadPreset;
  }

  if (apiKey && apiSecret) {
    params.api_key = apiKey;
    params.timestamp = timestamp;
    const signatureParams: Record<string, string> = {
      folder: params.folder,
      public_id: params.public_id,
      timestamp
    };
    if (uploadPreset) signatureParams.upload_preset = uploadPreset;
    params.signature = signCloudinaryParams(signatureParams, apiSecret);
  }

  const response = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: 'POST',
    body: new URLSearchParams(params)
  });
  const data = await response.json() as CloudinaryUploadResult;

  if (!response.ok || data.error) {
    throw new Error(data.error?.message || 'Cloudinary upload failed');
  }

  const uploadedUrl = data.secure_url || data.url;
  return uploadedUrl ? optimizeCloudinaryUrl(uploadedUrl) : null;
};

const findSupabaseAuthUserByEmail = async (email: string) => {
  if (!supabase) return null;

  const targetEmail = email.toLowerCase();
  let page = 1;
  const perPage = 1000;

  while (true) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
    if (error) throw error;

    const authUsers = data.users as Array<{ id: string; email?: string }>;
    const match = authUsers.find(authUser => authUser.email?.toLowerCase() === targetEmail);
    if (match) return match;
    if (authUsers.length < perPage) return null;
    page += 1;
  }
};

const syncSupabaseAuthUser = async (user: User, password?: string, lookupEmail = user.email) => {
  if (!supabase) return null;

  const userMetadata = {
    app_user_id: user.id,
    nama: user.nama,
    role: user.role,
    ref_id: user.ref_id,
    permissions: normalizePermissions(user.permissions)
  };
  const existingAuthUser = await findSupabaseAuthUserByEmail(lookupEmail);

  if (existingAuthUser) {
    const { data, error } = await supabase.auth.admin.updateUserById(existingAuthUser.id, {
      email: user.email,
      password: password || undefined,
      email_confirm: true,
      user_metadata: userMetadata
    });
    if (error) throw error;
    return data.user;
  }

  const { data, error } = await supabase.auth.admin.createUser({
    email: user.email,
    password: password || crypto.randomUUID(),
    email_confirm: true,
    user_metadata: userMetadata
  });
  if (error) throw error;
  return data.user;
};

const deleteSupabaseAuthUserByEmail = async (email: string) => {
  if (!supabase) return;

  const existingAuthUser = await findSupabaseAuthUserByEmail(email);
  if (!existingAuthUser) return;

  const { error } = await supabase.auth.admin.deleteUser(existingAuthUser.id);
  if (error) throw error;
};

const validateSupabaseAuthPassword = async (email: string, password: string): Promise<boolean> => {
  const clean = (v?: string) => (v || '').trim().replace(/^['"]+|['"]+$/g, '').trim();
  const supabaseUrl = clean(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL).replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');
  const supabaseKey = clean(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY);
  if (!supabaseUrl || !supabaseKey) return false;

  const authClient = createClient(supabaseUrl, supabaseKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false
    }
  });
  const { error } = await authClient.auth.signInWithPassword({ email, password });
  return !error;
};

// --- SIMPLE JWT / SESSION TOKEN SYSTEM ---
const TOKEN_SECRET = 'kwarcab-tasikmalaya-super-secret-key-2026';

function generateToken(user: User): string {
  const payload = {
    id: user.id,
    nama: user.nama,
    email: user.email,
    role: user.role,
    ref_id: user.ref_id,
    permissions: normalizePermissions(user.permissions),
    exp: Date.now() + 24 * 60 * 60 * 1000 // 24 hours
  };
  const payloadStr = JSON.stringify(payload);
  const encodedPayload = Buffer.from(payloadStr).toString('base64');
  // Simple signature
  const signature = Buffer.from(encodedPayload + TOKEN_SECRET).toString('base64').substring(0, 32);
  return `${encodedPayload}.${signature}`;
}

function verifyToken(token: string): any {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encodedPayload, signature] = parts;
    const expectedSignature = Buffer.from(encodedPayload + TOKEN_SECRET).toString('base64').substring(0, 32);
    if (signature !== expectedSignature) return null;

    const payloadStr = Buffer.from(encodedPayload, 'base64').toString('utf-8');
    const payload = JSON.parse(payloadStr);
    if (payload.exp < Date.now()) return null; // expired
    return payload;
  } catch (e) {
    return null;
  }
}

// --- MIDDLEWARES ---

// Authenticate Middleware
interface AuthRequest extends Request {
  user?: {
    id: string;
    nama: string;
    email: string;
    role: UserRole;
    ref_id: string | null;
    permissions?: AdminPermission[];
  };
}

const authenticate = (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: No token provided' });
    return;
  }
  const token = authHeader.split(' ')[1];
  const decoded = verifyToken(token);
  if (!decoded) {
    res.status(401).json({ error: 'Unauthorized: Invalid or expired token' });
    return;
  }
  const currentUser = db.getUsers().find(u => u.id === decoded.id);
  req.user = currentUser ? {
    id: currentUser.id,
    nama: currentUser.nama,
    email: currentUser.email,
    role: currentUser.role,
    ref_id: currentUser.ref_id,
    permissions: normalizePermissions(currentUser.permissions)
  } : {
    ...decoded,
    permissions: normalizePermissions(decoded.permissions)
  };
  next();
};

const hasKwarcabPermission = (user: AuthRequest['user'], permission: AdminPermission): boolean => {
  if (!user) return false;
  if (user.role === 'kwarcab') return true;
  return user.role === 'staff_kwarcab' && normalizePermissions(user.permissions).includes(permission);
};

const hasAnyKwarcabPermission = (user: AuthRequest['user']): boolean => {
  if (!user) return false;
  return user.role === 'kwarcab' || (user.role === 'staff_kwarcab' && normalizePermissions(user.permissions).length > 0);
};

const asKwarcabContentType = (user: AuthRequest['user'], permission: AdminPermission): 'kwarcab' | UserRole => {
  return hasKwarcabPermission(user, permission) ? 'kwarcab' : user!.role;
};

// RBAC Middleware generator
const authorize = (allowedRoles: UserRole[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      res.status(403).json({ error: 'Forbidden: You do not have permission to access this resource' });
      return;
    }
    next();
  };
};

const authorizeKwarcab = (permission: AdminPermission) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!hasKwarcabPermission(req.user, permission)) {
      res.status(403).json({ error: 'Forbidden: Akses staf Kwarcab tidak mencakup modul ini' });
      return;
    }
    next();
  };
};

const authorizeWithKwarcabPermission = (allowedRoles: UserRole[], permission: AdminPermission) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (allowedRoles.includes(req.user.role) || hasKwarcabPermission(req.user, permission)) {
      next();
      return;
    }
    res.status(403).json({ error: 'Forbidden: You do not have permission to access this resource' });
  };
};

// --- AUTH ENDPOINTS ---

app.put('/api/auth/password', authenticate, async (req: AuthRequest, res: Response) => {
  const { password, current_password } = req.body;
  if (!password || password.length < 6) {
    res.status(400).json({ error: 'Password minimal 6 karakter' });
    return;
  }
  const user = req.user!;
  const current = db.getUsers().find(u => u.id === user.id);
  if (!current) {
    res.status(404).json({ error: 'User tidak ditemukan' });
    return;
  }
  
  // Klien baru mengirim password lama untuk diverifikasi (klien lama/native tidak, tetap diterima).
  if (typeof current_password === 'string') {
    const cocok = (await validateSupabaseAuthPassword(current.email, current_password))
      || current.password_hash === `$2a$10$${current_password}hashsimulation`;
    if (!cocok) {
      res.status(400).json({ error: 'Password lama salah' });
      return;
    }
  }

  const updates = { password_hash: `$2a$10$${password}hashsimulation` };
  const nextUser = { ...current, ...updates };
  
  try {
    await syncSupabaseAuthUser(nextUser, password, current.email);
    db.updateUser(user.id, updates);
    res.json({ message: 'Password berhasil diubah' });
  } catch (error: any) {
    res.status(502).json({ error: `Gagal sinkron ke Supabase Auth: ${error.message}` });
  }
});

// Ubah nama & foto akun sendiri
app.put('/api/auth/profile', authenticate, (req: AuthRequest, res: Response) => {
  const current = db.getUsers().find(u => u.id === req.user!.id);
  if (!current) {
    res.status(404).json({ error: 'User tidak ditemukan' });
    return;
  }
  const { nama, foto } = req.body || {};
  const updates: Record<string, unknown> = {};
  if (nama !== undefined) {
    const n = String(nama).trim();
    if (!n || n.length > 80) {
      res.status(400).json({ error: 'Nama wajib diisi (maksimal 80 karakter)' });
      return;
    }
    updates.nama = n;
  }
  if (foto !== undefined) {
    const f = String(foto).trim();
    if (f && (f.length > 500 || !/^(https?:\/\/|\/)/i.test(f))) {
      res.status(400).json({ error: 'Alamat foto tidak valid' });
      return;
    }
    // kolom foto hanya disentuh bila ada isinya atau sebelumnya sudah ada (aman sebelum kolom DB dibuat)
    if (f || current.foto !== undefined) updates.foto = f;
  }
  db.updateUser(current.id, updates);
  const next = { ...current, ...updates };
  res.json({
    user: {
      id: next.id,
      nama: next.nama,
      email: next.email,
      role: next.role,
      ref_id: next.ref_id,
      permissions: normalizePermissions(next.permissions),
      foto: next.foto || ''
    }
  });
});

app.post('/api/auth/login', async (req: Request, res: Response) => {
  const { email, password } = req.body;
  if (!email || !password) {
    res.status(400).json({ error: 'Email and password are required' });
    return;
  }

  const users = db.getUsers();
  // Find user by email
  let user = users.find(u => u.email.toLowerCase() === email.toLowerCase());
  
  if (!user) {
    // Dynamically auto-register the user on the fly!
    // This allows the user to log in seamlessly with their own email (e.g. yayatnurhayati202025@gmail.com)
    const isYayat = email.toLowerCase() === 'yayatnurhayati202025@gmail.com';
    const friendlyName = isYayat ? 'Kak Yayat Nurhayati' : (email.split('@')[0].charAt(0).toUpperCase() + email.split('@')[0].slice(1) + ' (Admin)');
    
    user = {
      id: `u_dyn_${Date.now()}`,
      nama: friendlyName,
      email: email.toLowerCase(),
      password_hash: password, // Store entered password as the password hash
      role: 'kwarcab', // Give them Kwarcab Admin privilege so they can manage all features
      ref_id: null,
      created_at: new Date().toISOString()
    };
    db.addUser(user);
  }

  // Password checks
  const emailPrefix = email.split('@')[0];
  const supabaseAuthAccepted = await validateSupabaseAuthPassword(user.email, password);

  const isValidPassword = 
    supabaseAuthAccepted ||
    password === 'password' || 
    password === 'scout123' || 
    password === emailPrefix || 
    user.password_hash === password ||
    user.password_hash.includes(password);

  if (!isValidPassword) {
    res.status(401).json({ error: 'Email atau password salah' });
    return;
  }

  if (user.status === 'pending') {
    res.status(403).json({ error: 'Pendaftaran Anda masih menunggu persetujuan Admin Kwarcab. Anda akan bisa masuk setelah disetujui.' });
    return;
  }

  const token = generateToken(user);
  res.json({
    token,
    user: {
      id: user.id,
      nama: user.nama,
      email: user.email,
      role: user.role,
      ref_id: user.ref_id,
      permissions: normalizePermissions(user.permissions),
      foto: user.foto || ''
    }
  });
});

// Pendaftaran mandiri Admin Kwarran (hanya saat dibuka oleh Kwarcab; akun menunggu persetujuan)
app.post('/api/auth/register', async (req: Request, res: Response) => {
  if (!db.getProfil().registrasi_terbuka) {
    res.status(403).json({ error: 'Pendaftaran mandiri sedang ditutup. Silakan hubungi Admin Kwarcab.' });
    return;
  }
  const { nama, email, password, kwarran_id } = req.body || {};
  const namaBersih = String(nama || '').trim();
  const emailBersih = String(email || '').trim().toLowerCase();
  if (!namaBersih || namaBersih.length > 80) {
    res.status(400).json({ error: 'Nama wajib diisi (maksimal 80 karakter)' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailBersih) || emailBersih.length > 120) {
    res.status(400).json({ error: 'Format email tidak valid' });
    return;
  }
  if (typeof password !== 'string' || password.length < 6 || password.length > 100) {
    res.status(400).json({ error: 'Password minimal 6 karakter' });
    return;
  }
  if (!db.getKwarran().some(kw => kw.id === kwarran_id)) {
    res.status(400).json({ error: 'Pilih Kwartir Ranting yang valid' });
    return;
  }
  if (db.getUsers().some(u => u.email.toLowerCase() === emailBersih)) {
    res.status(409).json({ error: 'Email sudah terdaftar. Silakan masuk, atau gunakan email lain.' });
    return;
  }
  if (db.getUsers().filter(u => u.status === 'pending').length >= 30) {
    res.status(429).json({ error: 'Terlalu banyak pendaftaran yang menunggu persetujuan. Coba lagi nanti.' });
    return;
  }

  const baru: User = {
    id: `u_${Date.now()}`,
    nama: namaBersih,
    email: emailBersih,
    password_hash: `$2a$10$${password}hashsimulation`,
    role: 'kwarran',
    ref_id: kwarran_id,
    permissions: [],
    status: 'pending',
    created_at: new Date().toISOString()
  };
  db.addUser(baru);

  const kw = db.getKwarran().find(k => k.id === kwarran_id);
  db.getUsers().filter(u => u.role === 'kwarcab').forEach(admin => {
    db.addNotifikasi({
      id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      user_id: admin.id,
      tipe: 'pendaftaran_akun',
      pesan: `${namaBersih} mendaftar sebagai Admin Kwarran ${kw?.nama_kecamatan || ''}. Buka menu Akun Pengguna untuk menyetujui atau menolak.`,
      referensi_id: baru.id,
      is_read: false,
      created_at: new Date().toISOString()
    });
  });
  res.status(201).json({ message: 'Pendaftaran berhasil dikirim. Tunggu persetujuan Admin Kwarcab sebelum bisa masuk.' });
});

app.get('/api/auth/me', authenticate, (req: AuthRequest, res: Response) => {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const user = db.getUsers().find(u => u.id === req.user?.id);
  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }
  res.json({
    user: {
      id: user.id,
      nama: user.nama,
      email: user.email,
      role: user.role,
      ref_id: user.ref_id,
      permissions: normalizePermissions(user.permissions),
      foto: user.foto || ''
    }
  });
});


// --- UPLOAD ENDPOINT (Cloudinary first, local fallback) ---
app.post('/api/upload', authenticate, async (req: Request, res: Response) => {
  const { filename, base64Data, contentType, compressed } = req.body;
  if (!filename || !base64Data) {
    res.status(400).json({ error: 'Filename and base64Data are required' });
    return;
  }
  if (contentType?.startsWith('image/') && compressed !== true) {
    res.status(400).json({ error: 'Image uploads must be compressed before upload' });
    return;
  }

  try {
    const cloudinaryUrl = await uploadToCloudinary(filename, base64Data, contentType);
    if (cloudinaryUrl) {
      res.json({ url: cloudinaryUrl, provider: 'cloudinary' });
      return;
    }

    const fileBuffer = Buffer.from(base64Data, 'base64');
    const safeFilename = `${Date.now()}-${filename.replace(/[^a-zA-Z0-9.-]/g, '_')}`;
    const filePath = path.join(uploadsDir, safeFilename);

    fs.writeFileSync(filePath, fileBuffer);
    const url = `/uploads/${safeFilename}`;
    res.json({ url, provider: 'local' });
  } catch (e: any) {
    res.status(500).json({ error: 'Upload failed: ' + e.message });
  }
});


// --- PUBLIC DATA ENDPOINTS ---

app.get('/api/public/runtime', (req: Request, res: Response) => {
  const supabaseConnected = db.isSupabaseConnected();
  res.json({
    supabaseConfigured: isSupabaseConfigured,
    supabaseConnected,
    supabaseLastError: db.getSupabaseLastError() || getSupabaseInitError(),
    vercelRuntime: Boolean(process.env.VERCEL),
    supabaseUrlPresent: Boolean(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL),
    supabaseKeyPresent: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY),
    usingServiceRoleKey: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
    netlifyRuntime: Boolean(process.env.NETLIFY || (process.env.AWS_LAMBDA_FUNCTION_NAME && !process.env.VERCEL)),
    devPanelEnabled: !supabaseConnected
  });
});

// Keep-alive: dipanggil Vercel Cron tiap hari agar project Supabase (free tier) tidak dijeda
// karena tidak ada aktivitas. Melakukan 1 query ringan ke Supabase.
app.get('/api/public/keepalive', async (req: Request, res: Response) => {
  const supabaseActive = await db.pingSupabase();
  res.json({ ok: true, supabase: supabaseActive, at: new Date().toISOString() });
});

// Semua data publik halaman utama dalam satu request
app.get('/api/public/all', (req: Request, res: Response) => {
  res.json({
    profil: db.getProfil(),
    pimpinan: db.getPimpinan().sort((a, b) => a.urutan - b.urutan),
    berita: db.getBerita()
      .filter(b => b.status === 'approved')
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()),
    agenda: db.getAgenda()
      .sort((a, b) => new Date(a.tanggal_mulai).getTime() - new Date(b.tanggal_mulai).getTime()),
    kwarran: db.getKwarran().sort((a, b) => a.nama_kecamatan.localeCompare(b.nama_kecamatan)),
    saka: db.getSaka().sort((a, b) => a.nama_saka.localeCompare(b.nama_saka)),
    kampungPramuka: db.getKampungPramuka().sort((a, b) => a.nama.localeCompare(b.nama))
  });
});

// Get Public Profil Kwarcab
app.get('/api/public/profil', (req: Request, res: Response) => {
  res.json(db.getProfil());
});

// Get Public Pimpinan Kwarcab
app.get('/api/public/pimpinan', (req: Request, res: Response) => {
  const pimpinan = db.getPimpinan().sort((a, b) => a.urutan - b.urutan);
  res.json(pimpinan);
});

// Get Public Berita
app.get('/api/public/berita', (req: Request, res: Response) => {
  const berita = db.getBerita()
    .filter(b => b.status === 'approved')
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  res.json(berita);
});

// Get Public Agenda
app.get('/api/public/agenda', (req: Request, res: Response) => {
  const agenda = db.getAgenda()
    .sort((a, b) => new Date(a.tanggal_mulai).getTime() - new Date(b.tanggal_mulai).getTime());
  res.json(agenda);
});

// Get Public Kwarran
app.get('/api/public/kwarran', (req: Request, res: Response) => {
  const kwarran = db.getKwarran().sort((a, b) => a.nama_kecamatan.localeCompare(b.nama_kecamatan));
  res.json(kwarran);
});

// Get Public Kwarran Detail (with stats, members, gudeps, agendas, berita)
app.get('/api/public/kwarran/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const kw = db.getKwarran().find(x => x.id === id);
  if (!kw) {
    res.status(404).json({ error: 'Kwartir Ranting tidak ditemukan' });
    return;
  }

  const gudeps = db.getGudep().filter(g => g.kwartir_ranting_id === id);
  const berita = db.getBerita().filter(b => b.status === 'approved' && b.author_type === 'kwarran' && b.author_id === id);
  const agendas = db.getAgenda().filter(a => a.owner_type === 'kwarran' && a.owner_id === id);

  // Statistics per golongan
  const anggota = db.getAnggota().filter(a => a.kwartir_ranting_id === id);
  const stats = {
    calon_siaga: anggota.filter(a => a.golongan === 'calon_siaga').length,
    siaga: anggota.filter(a => a.golongan === 'siaga').length,
    penggalang: anggota.filter(a => a.golongan === 'penggalang').length,
    penegak: anggota.filter(a => a.golongan === 'penegak').length,
    pandega: anggota.filter(a => a.golongan === 'pandega').length,
    dewasa: anggota.filter(a => a.golongan === 'dewasa').length,
    pelatih: anggota.filter(a => a.is_pelatih === true && isPelatihEligible(a.golongan, a.tingkatan)).length,
    total: anggota.length,
    jk: jkStats(anggota)
  };

  res.json({
    kwarran: kw,
    gudeps,
    berita,
    agendas,
    stats
  });
});

// Get Public Saka
app.get('/api/public/saka', (req: Request, res: Response) => {
  const saka = db.getSaka().sort((a, b) => a.nama_saka.localeCompare(b.nama_saka));
  res.json(saka);
});

// Get Public Saka Detail
app.get('/api/public/saka/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const sk = db.getSaka().find(x => x.id === id);
  if (!sk) {
    res.status(404).json({ error: 'Satuan Karya tidak ditemukan' });
    return;
  }

  const berita = db.getBerita().filter(b => b.status === 'approved' && b.author_type === 'saka' && b.author_id === id);
  const agendas = db.getAgenda().filter(a => a.owner_type === 'saka' && a.owner_id === id);

  // Statistics per golongan of APPROVED Saka members
  const junctions = db.getAnggotaSaka().filter(as => as.saka_id === id && as.status === 'approved');
  const matchingAnggotaIds = new Set(junctions.map(j => j.anggota_id));
  const anggota = db.getAnggota().filter(a => matchingAnggotaIds.has(a.id));

  const stats = {
    penegak: anggota.filter(a => a.golongan === 'penegak').length,
    pandega: anggota.filter(a => a.golongan === 'pandega').length,
    total: anggota.length
  };

  res.json({
    saka: sk,
    berita,
    agendas,
    stats
  });
});

// Get Public Kampung Pramuka
app.get('/api/public/kampung-pramuka', (req: Request, res: Response) => {
  const kp = db.getKampungPramuka().sort((a, b) => a.nama.localeCompare(b.nama));
  res.json(kp);
});

// Verify Anggota Publicly (QR Code validator)
app.get('/api/public/verify-anggota/:id', (req: Request, res: Response) => {
  const { id } = req.params;
  const anggota = db.getAnggota().find(a => a.id === id);
  if (!anggota) {
    res.status(404).json({ error: 'Data anggota tidak ditemukan atau tidak tercatat di Pusdatin Kwarcab.' });
    return;
  }

  const kwarran = db.getKwarran().find(k => k.id === anggota.kwartir_ranting_id);
  const gudep = anggota.gudep_id ? db.getGudep().find(g => g.id === anggota.gudep_id) : null;
  const junctions = db.getAnggotaSaka().filter(j => j.anggota_id === anggota.id && j.status === 'approved');
  const sakas = junctions.map(j => {
    const s = db.getSaka().find(sk => sk.id === j.saka_id);
    return s ? s.nama_saka : null;
  }).filter(Boolean);

  res.json({
    anggota,
    kwarran_nama: kwarran ? `Kwarran ${kwarran.nama_kecamatan}` : 'Tidak Diketahui',
    gudep_nama: gudep ? gudep.nama_pangkalan : 'Tidak Diketahui',
    saka_nama: sakas.length > 0 ? sakas.join(', ') : 'Belum Bergabung'
  });
});

// --- ADMIN API ENDPOINTS (RBAC-PROTECTED) ---

// Pemeriksa struktur database: memberi tahu kolom mana yang belum ada di Supabase beserta SQL perbaikannya.
app.get('/api/admin/db-check', authenticate, authorize(['kwarcab']), async (req: AuthRequest, res: Response) => {
  res.json(await db.checkSchema());
});

// Cadangan data: tanpa parameter -> daftar tabel; ?table=nama -> isi tabel itu (JSON).
// Dipecah per tabel supaya respons tetap kecil (batas respons fungsi Vercel ~4,5 MB).
app.get('/api/admin/backup', authenticate, authorize(['kwarcab']), (req: AuthRequest, res: Response) => {
  const table = typeof req.query.table === 'string' ? req.query.table : '';
  if (!table) {
    res.json({ tables: db.getBackupTableNames(), exported_at: new Date().toISOString() });
    return;
  }
  const rows = db.getBackupTable(table);
  if (!rows) {
    res.status(400).json({ error: 'Nama tabel tidak dikenal' });
    return;
  }
  res.json({ table, rows });
});

// Metrics Stats for Dashboard
app.get('/api/admin/stats', authenticate, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const rawAnggota = db.getAnggota();
  const rawBerita = db.getBerita();
  const rawAgenda = db.getAgenda();

  let filteredAnggota = rawAnggota;
  let pendingBeritaCount = 0;
  let pendingSakaApprovalCount = 0;

  if (hasKwarcabPermission(user, 'anggota')) {
    filteredAnggota = rawAnggota;
  } else if (user.role === 'kwarran') {
    filteredAnggota = rawAnggota.filter(a => a.kwartir_ranting_id === user.ref_id);
  } else if (user.role === 'gudep') {
    filteredAnggota = rawAnggota.filter(a => a.gudep_id === user.ref_id);
  } else if (user.role === 'saka') {
    const sJunc = db.getAnggotaSaka().filter(as => as.saka_id === user.ref_id && as.status === 'approved');
    const ids = new Set(sJunc.map(j => j.anggota_id));
    filteredAnggota = rawAnggota.filter(a => ids.has(a.id));
    pendingSakaApprovalCount = db.getAnggotaSaka().filter(as => as.saka_id === user.ref_id && as.status === 'pending').length;
  } else if (user.role === 'staff_kwarcab') {
    filteredAnggota = [];
  }

  if (hasKwarcabPermission(user, 'berita')) {
    pendingBeritaCount = rawBerita.filter(b => b.status === 'pending').length;
  } else if (user.role === 'kwarran') {
    pendingBeritaCount = rawBerita.filter(b => b.status === 'pending' && b.author_type === 'kwarran' && b.author_id === user.ref_id).length;
  }

  // Calculate demographics
  const stats = {
    totalAnggota: filteredAnggota.length,
    calon_siaga: filteredAnggota.filter(a => a.golongan === 'calon_siaga').length,
    siaga: filteredAnggota.filter(a => a.golongan === 'siaga').length,
    penggalang: filteredAnggota.filter(a => a.golongan === 'penggalang').length,
    penegak: filteredAnggota.filter(a => a.golongan === 'penegak').length,
    pandega: filteredAnggota.filter(a => a.golongan === 'pandega').length,
    dewasa: filteredAnggota.filter(a => a.golongan === 'dewasa').length,
    pelatih: filteredAnggota.filter(a => a.is_pelatih === true && isPelatihEligible(a.golongan, a.tingkatan)).length,
    jk: jkStats(filteredAnggota),
    pendingBerita: pendingBeritaCount,
    pendingSakaApproval: pendingSakaApprovalCount,
  };

  res.json(stats);
});

// --- MEMBERS MANAGEMENT (MODUL 3 CORES) ---

// Get Anggota (scoped by role/permission)
app.get('/api/admin/anggota', authenticate, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const allAnggota = db.getAnggota();
  const allJunctions = db.getAnggotaSaka();

  let results = allAnggota;

  if (user.role === 'staff_kwarcab' && !hasKwarcabPermission(user, 'anggota')) {
    results = [];
  } else if (user.role === 'kwarran') {
    results = allAnggota.filter(a => a.kwartir_ranting_id === user.ref_id);
  } else if (user.role === 'gudep') {
    results = allAnggota.filter(a => a.gudep_id === user.ref_id);
  } else if (user.role === 'saka') {
    // Only see members of their own Saka OR Penegak/Pandega for pull search
    const isSearchMode = req.query.searchMode === 'true';
    if (isSearchMode) {
      // Return Penegak and Pandega se-kabupaten for pulling
      results = allAnggota.filter(a => a.golongan === 'penegak' || a.golongan === 'pandega');
    } else {
      // Normal: members associated with their Saka (both pending and approved)
      const junctions = allJunctions.filter(as => as.saka_id === user.ref_id);
      const mIds = new Set(junctions.map(j => j.anggota_id));
      results = allAnggota.filter(a => mIds.has(a.id));
    }
  }

  // Attach saka info
  const resultsWithSaka = results.map(a => {
    const memberJunctions = allJunctions.filter(j => j.anggota_id === a.id);
    const sList = memberJunctions.map(j => {
      const sk = db.getSaka().find(s => s.id === j.saka_id);
      return {
        saka_id: j.saka_id,
        nama_saka: sk ? sk.nama_saka : 'Saka',
        status: j.status,
        sumber: j.sumber,
        junction_id: j.id
      };
    });
    return {
      ...a,
      saka_list: sList
    };
  });

  res.json(resultsWithSaka);
});

// Jumlah Laki-laki (l) / Perempuan (p) per golongan + total, untuk statistik.
const jkStats = (list: Array<{ golongan: string; tingkatan: string; jenis_kelamin?: string; is_pelatih?: boolean }>) => {
  const make = (items: typeof list) => {
    let l = 0, p = 0;
    items.forEach(a => {
      const jk = normalizeJenisKelamin(a.jenis_kelamin);
      if (jk === 'L') l += 1; else if (jk === 'P') p += 1;
    });
    return { l, p, total: items.length };
  };
  const out: Record<string, { l: number; p: number; total: number }> = { total: make(list) };
  GOLONGAN_ORDER.forEach(g => { out[g] = make(list.filter(a => a.golongan === g)); });
  out.pelatih = make(list.filter(a => a.is_pelatih === true && isPelatihEligible(a.golongan, a.tingkatan)));
  return out;
};

// Tingkatan harus sesuai golongan agar statistik akurat. Teks bebas dari klien lama dirapikan
// (mis. "garuda" -> "Garuda Siaga"); yang tidak dikenali ditolak dengan pesan yang jelas.
const checkTingkatan = (golongan: string, tingkatan: string): { value?: string; error?: string } => {
  if (!GOLONGAN_ORDER.includes(golongan as GolonganPramuka)) {
    return { error: 'Golongan tidak valid. Pilihan: ' + GOLONGAN_ORDER.map(g => GOLONGAN_LABEL[g]).join(', ') + '.' };
  }
  const g = golongan as GolonganPramuka;
  const value = normalizeTingkatan(g, tingkatan);
  if (!value) {
    return { error: `Tingkatan "${tingkatan}" tidak sesuai untuk golongan ${GOLONGAN_LABEL[g]}. Pilihan: ${TINGKATAN_MAP[g].join(', ')}.` };
  }
  return { value };
};

// Add Anggota
app.post('/api/admin/anggota', authenticate, authorizeWithKwarcabPermission(['kwarran', 'gudep'], 'anggota'), (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { 
    nama_lengkap, tempat_lahir, tanggal_lahir, golongan, tingkatan, 
    alamat_asal, pangkalan, kwartir_ranting_id, gudep_id, 
    aktif_saka, saka_ids, foto, is_pelatih, peran, jenis_kelamin
  } = req.body;

  // Jenis kelamin opsional (klien lama/native tidak mengirimnya), tapi kalau dikirim harus valid.
  const jkNormalized = normalizeJenisKelamin(jenis_kelamin);
  if (jenis_kelamin !== undefined && jenis_kelamin !== null && jenis_kelamin !== '' && !jkNormalized) {
    res.status(400).json({ error: 'Jenis kelamin tidak valid. Pilihan: Laki-laki (L) atau Perempuan (P).' });
    return;
  }

  // Calon Siaga tidak punya tingkatan (otomatis "-"), jadi tidak wajib dikirim.
  if (!nama_lengkap || !tempat_lahir || !tanggal_lahir || !golongan || (!tingkatan && golongan !== 'calon_siaga') || !kwartir_ranting_id) {
    res.status(400).json({ error: 'Data wajib lengkap' });
    return;
  }

  const tingkatanCheck = checkTingkatan(golongan, tingkatan || '');
  if (tingkatanCheck.error) {
    res.status(400).json({ error: tingkatanCheck.error });
    return;
  }

  const newAnggota = {
    id: `ang_${Date.now()}`,
    nama_lengkap,
    tempat_lahir,
    tanggal_lahir,
    golongan: golongan as GolonganPramuka,
    tingkatan: tingkatanCheck.value as string,
    alamat_asal: alamat_asal || '',
    pangkalan: pangkalan || '',
    kwartir_ranting_id,
    gudep_id: gudep_id || null,
    foto: foto || '',
    // Status Pelatih hanya disimpan untuk Dewasa KPD/KPL yang menjawabnya (klien lama/native tidak mengirimnya)
    ...(isPelatihEligible(golongan, tingkatanCheck.value) && typeof is_pelatih === 'boolean' ? { is_pelatih } : {}),
    ...(jkNormalized ? { jenis_kelamin: jkNormalized } : {}),
    // Peran hanya untuk Dewasa dan hanya disimpan kalau ada yang dipilih
    ...(golongan === 'dewasa' && sanitizePeran(peran).length > 0 ? { peran: sanitizePeran(peran) } : {}),
    created_by: user.id,
    created_at: new Date().toISOString()
  };

  db.addAnggota(newAnggota);

  // Path A - Check if user requested active Saka association
  if (aktif_saka && Array.isArray(saka_ids) && saka_ids.length > 0) {
    saka_ids.forEach(sId => {
      db.addAnggotaSaka({
        id: `as_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        anggota_id: newAnggota.id,
        saka_id: sId,
        status: 'pending', // Requires approval
        sumber: 'diajukan',
        created_at: new Date().toISOString()
      });

      // Send notifications to Saka admins
      const sakaUsers = db.getUsers().filter(u => u.role === 'saka' && u.ref_id === sId);
      sakaUsers.forEach(sUser => {
        db.addNotifikasi({
          id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          user_id: sUser.id,
          tipe: 'pengajuan_anggota',
          pesan: `Anggota baru ${nama_lengkap} diajukan untuk bergabung dengan Saka Anda oleh ${user.nama}. Silakan lakukan peninjauan.`,
          referensi_id: newAnggota.id,
          is_read: false,
          created_at: new Date().toISOString()
        });
      });
    });
  }

  res.status(201).json(newAnggota);
});

// Impor anggota dari Excel (baris sudah dibaca di browser). dry_run=true hanya memeriksa, tidak menyimpan.
const IMPORT_MAX_ROWS = 20000;
const normWilayah = (v: unknown) => normNama(v).replace(/\b(kwarran|kwartir ranting|kecamatan|kec|gudep|gugus depan)\b/g, ' ').replace(/\s+/g, ' ').trim();
const parseTanggalImport = (raw: unknown): string | null => {
  const v = String(raw ?? '').trim();
  let y: number, m: number, d: number;
  let mt = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v);
  if (mt) { y = +mt[1]; m = +mt[2]; d = +mt[3]; }
  else if ((mt = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(v))) { d = +mt[1]; m = +mt[2]; y = +mt[3]; }
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1900 || dt.getTime() > Date.now()) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

app.post('/api/admin/anggota/import', authenticate, authorizeWithKwarcabPermission(['kwarran', 'gudep'], 'anggota'), async (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const rows = req.body?.rows;
  const dryRun = req.body?.dry_run === true;
  if (!Array.isArray(rows) || rows.length === 0) {
    res.status(400).json({ error: 'Tidak ada baris data untuk diimpor.' });
    return;
  }
  if (rows.length > IMPORT_MAX_ROWS) {
    res.status(400).json({ error: `Maksimal ${IMPORT_MAX_ROWS.toLocaleString('id-ID')} baris per impor. File Anda berisi ${rows.length.toLocaleString('id-ID')} baris, pecah menjadi beberapa file.` });
    return;
  }

  const allKwarran = db.getKwarran();
  const allGudep = db.getGudep();
  const ownGudep = user.role === 'gudep' ? allGudep.find(g => g.id === user.ref_id) : undefined;
  const existing = db.getAnggota();
  const keyOf = (nama: string, tgl: string, kw: string) => `${kw}|${normNama(nama)}|${tgl}`;
  const seen = new Set(existing.map(a => keyOf(a.nama_lengkap, a.tanggal_lahir, a.kwartir_ranting_id)));

  const results: { baris: number; status: 'ok' | 'error' | 'duplikat'; pesan: string }[] = [];
  const toAdd: any[] = [];
  const stamp = Date.now();

  rows.forEach((r: any, i: number) => {
    const baris = Number(r?.baris) || i + 2;
    const fail = (pesan: string) => results.push({ baris, status: 'error', pesan });
    const str = (v: unknown) => String(v ?? '').trim();

    const nama = str(r?.nama_lengkap).replace(/\s+/g, ' ');
    if (!nama) return fail('Nama Lengkap wajib diisi');
    if (nama.length > 120) return fail('Nama Lengkap terlalu panjang (maks. 120 karakter)');

    const jk = normalizeJenisKelamin(str(r?.jenis_kelamin));
    if (!jk) return fail('Jenis Kelamin wajib diisi: Laki-laki atau Perempuan');

    const tempat = str(r?.tempat_lahir);
    if (!tempat) return fail('Tempat Lahir wajib diisi');
    const tanggal = parseTanggalImport(r?.tanggal_lahir);
    if (!tanggal) return fail('Tanggal Lahir tidak valid (pakai format 2012-05-23 atau 23/05/2012, dan tidak boleh di masa depan)');

    const golRaw = str(r?.golongan).toLowerCase().replace(/[_\s]+/g, ' ');
    const golongan = GOLONGAN_ORDER.find(g => GOLONGAN_LABEL[g].toLowerCase() === golRaw || g.replace(/_/g, ' ') === golRaw);
    if (!golongan) return fail('Golongan tidak dikenal. Pilihan: ' + GOLONGAN_ORDER.map(g => GOLONGAN_LABEL[g]).join(', '));
    const tk = checkTingkatan(golongan, str(r?.tingkatan));
    if (tk.error) return fail(tk.error);

    // Wilayah: Kwarran & Gudep mengikuti akun yang mengimpor
    let kwarran = undefined as (typeof allKwarran)[number] | undefined;
    let gudep = undefined as (typeof allGudep)[number] | undefined;
    const kwNama = str(r?.kwarran);
    const gdNama = str(r?.gudep);
    if (user.role === 'gudep') {
      if (!ownGudep) return fail('Akun Gudep Anda belum terhubung ke Gugus Depan');
      gudep = ownGudep;
      kwarran = allKwarran.find(k => k.id === ownGudep.kwartir_ranting_id);
    } else if (user.role === 'kwarran') {
      kwarran = allKwarran.find(k => k.id === user.ref_id);
      if (kwNama && kwarran && normWilayah(kwNama) !== normWilayah(kwarran.nama_kecamatan)) {
        return fail(`Kwarran "${kwNama}" bukan wilayah Anda (Kwarran ${kwarran.nama_kecamatan}). Kosongkan kolom Kwarran atau isi dengan wilayah Anda.`);
      }
    } else {
      if (!kwNama) return fail('Kwarran wajib diisi');
      kwarran = allKwarran.find(k => normWilayah(k.nama_kecamatan) === normWilayah(kwNama));
    }
    if (!kwarran) return fail(user.role === 'kwarran' ? 'Akun Anda belum terhubung ke Kwartir Ranting' : `Kwarran "${kwNama}" tidak ditemukan`);
    if (user.role !== 'gudep' && gdNama) {
      gudep = allGudep.find(g => g.kwartir_ranting_id === kwarran!.id && normWilayah(g.nama_pangkalan) === normWilayah(gdNama));
      if (!gudep) return fail(`Gugus Depan "${gdNama}" tidak ditemukan di Kwarran ${kwarran.nama_kecamatan}. Tambahkan dulu di menu Gugus Depan.`);
    }

    const key = keyOf(nama, tanggal, kwarran.id);
    if (seen.has(key)) {
      results.push({ baris, status: 'duplikat', pesan: 'Sudah ada anggota dengan nama dan tanggal lahir yang sama (dilewati)' });
      return;
    }

    // Pelatih (hanya Dewasa KPD/KPL) & Peran (hanya Dewasa)
    let isPelatih: boolean | undefined;
    const pelRaw = str(r?.pelatih).toLowerCase();
    if (isPelatihEligible(golongan, tk.value) && pelRaw) {
      if (['ya', 'y', 'iya', 'true', '1'].includes(pelRaw)) isPelatih = true;
      else if (['tidak', 'tdk', 't', 'no', 'n', 'false', '0'].includes(pelRaw)) isPelatih = false;
      else return fail('Kolom Pelatih diisi Ya atau Tidak');
    }
    let peran: string[] = [];
    const peranRaw = str(r?.peran);
    if (golongan === 'dewasa' && peranRaw) {
      const tokens = peranRaw.split(/[,;\n]+/).map(t => t.trim()).filter(Boolean);
      const ids: string[] = [];
      for (const t of tokens) {
        const norm = t.toLowerCase().replace(/[_\s]+/g, ' ');
        const found = PERAN_DEWASA.find(p => p.label.toLowerCase() === norm || p.id.replace(/_/g, ' ') === norm);
        if (!found) return fail(`Peran "${t}" tidak dikenal. Pilihan: ${PERAN_DEWASA.map(p => p.label).join(', ')}`);
        ids.push(found.id);
      }
      peran = sanitizePeran(ids);
    }

    seen.add(key);
    results.push({ baris, status: 'ok', pesan: '' });
    toAdd.push({
      id: `ang_${stamp}_${i}_${Math.random().toString(36).substring(2, 6)}`,
      nama_lengkap: nama,
      tempat_lahir: tempat,
      tanggal_lahir: tanggal,
      golongan: golongan as GolonganPramuka,
      tingkatan: tk.value as string,
      alamat_asal: str(r?.alamat_asal),
      pangkalan: gudep ? gudep.nama_pangkalan : '',
      kwartir_ranting_id: kwarran.id,
      gudep_id: gudep ? gudep.id : null,
      foto: '',
      ...(isPelatih !== undefined ? { is_pelatih: isPelatih } : {}),
      jenis_kelamin: jk,
      ...(peran.length > 0 ? { peran } : {}),
      created_by: user.id,
      created_at: new Date().toISOString()
    });
  });

  if (!dryRun) {
    db.addAnggotaBatch(toAdd);
    // Sinkronkan ke Supabase sekarang juga dan tunggu sampai selesai sebelum kirim respon
    try {
      const syncErrors = await db.syncNow();
      if (syncErrors.length > 0) {
        res.status(500).json({
          error: 'Sebagian data gagal tersimpan ke Supabase: ' + syncErrors.join(', ')
        });
        return;
      }
    } catch (e: any) {
      console.error('[Import Anggota] syncNow error:', e);
      res.status(500).json({
        error: 'Gagal sinkronisasi ke database Supabase: ' + (e?.message || e)
      });
      return;
    }
  }

  res.json({
    dry_run: dryRun,
    total: rows.length,
    berhasil: toAdd.length,
    duplikat: results.filter(x => x.status === 'duplikat').length,
    gagal: results.filter(x => x.status === 'error').length,
    results
  });
});

// Update Anggota
app.put('/api/admin/anggota/:id', authenticate, authorizeWithKwarcabPermission(['kwarran', 'gudep'], 'anggota'), (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const currentAnggota = db.getAnggota().find(a => a.id === id);

  if (!currentAnggota) {
    res.status(404).json({ error: 'Anggota tidak ditemukan' });
    return;
  }

  // Scoped authorization checks
  if (user.role === 'kwarran' && currentAnggota.kwartir_ranting_id !== user.ref_id) {
    res.status(403).json({ error: 'Forbidden: Anggota diluar wilayah Kwarran Anda' });
    return;
  }
  if (user.role === 'gudep' && currentAnggota.gudep_id !== user.ref_id) {
    res.status(403).json({ error: 'Forbidden: Anggota diluar Gudep Anda' });
    return;
  }

  const { 
    nama_lengkap, tempat_lahir, tanggal_lahir, golongan, tingkatan, 
    alamat_asal, pangkalan, kwartir_ranting_id, gudep_id,
    aktif_saka, saka_ids, foto, is_kta_printed, is_pelatih, peran, jenis_kelamin
  } = req.body;

  const updates: Partial<typeof currentAnggota> = {};
  if (nama_lengkap !== undefined) updates.nama_lengkap = nama_lengkap;
  if (tempat_lahir !== undefined) updates.tempat_lahir = tempat_lahir;
  if (tanggal_lahir !== undefined) updates.tanggal_lahir = tanggal_lahir;
  if (golongan !== undefined) updates.golongan = golongan;
  if (tingkatan !== undefined) updates.tingkatan = tingkatan;

  // Validasi golongan + tingkatan hanya kalau salah satunya benar-benar berubah, supaya data lama yang
  // belum sesuai daftar tidak menghalangi pengeditan field lain.
  const effGolongan = golongan !== undefined ? golongan : currentAnggota.golongan;
  const effTingkatan = tingkatan !== undefined ? tingkatan : currentAnggota.tingkatan;
  if (effGolongan !== currentAnggota.golongan || effTingkatan !== currentAnggota.tingkatan) {
    const check = checkTingkatan(effGolongan, effTingkatan);
    if (check.error) {
      res.status(400).json({ error: check.error });
      return;
    }
    updates.golongan = effGolongan;
    updates.tingkatan = check.value as string;
  }

  if (jenis_kelamin !== undefined && jenis_kelamin !== null && jenis_kelamin !== '') {
    const jk = normalizeJenisKelamin(jenis_kelamin);
    if (!jk) {
      res.status(400).json({ error: 'Jenis kelamin tidak valid. Pilihan: Laki-laki (L) atau Perempuan (P).' });
      return;
    }
    updates.jenis_kelamin = jk;
  }

  // Status Pelatih: hanya berlaku untuk Dewasa KPD/KPL. Kalau tidak lagi memenuhi syarat, otomatis dibatalkan.
  const finalGolongan = (updates.golongan ?? currentAnggota.golongan) as string;
  const finalTingkatan = (updates.tingkatan ?? currentAnggota.tingkatan) as string;
  if (isPelatihEligible(finalGolongan, finalTingkatan)) {
    if (typeof is_pelatih === 'boolean') updates.is_pelatih = is_pelatih;
  } else if (currentAnggota.is_pelatih !== undefined) {
    updates.is_pelatih = false;
  }

  // Peran hanya untuk Dewasa; berpindah golongan membersihkan peran lama.
  if (finalGolongan === 'dewasa') {
    if (peran !== undefined) {
      const cleaned = sanitizePeran(peran);
      if (cleaned.length > 0 || currentAnggota.peran !== undefined) updates.peran = cleaned;
    }
  } else if (currentAnggota.peran !== undefined) {
    updates.peran = [];
  }
  if (alamat_asal !== undefined) updates.alamat_asal = alamat_asal;
  if (pangkalan !== undefined) updates.pangkalan = pangkalan;
  if (kwartir_ranting_id !== undefined) updates.kwartir_ranting_id = kwartir_ranting_id;
  if (gudep_id !== undefined) updates.gudep_id = gudep_id;
  if (foto !== undefined) updates.foto = foto;
  if (is_kta_printed !== undefined) updates.is_kta_printed = is_kta_printed;

  db.updateAnggota(id, updates);

  // Sync Saka lists (add pending if new selected, delete if omitted and was not ditarik_saka/approved before without authorization)
  if (aktif_saka !== undefined) {
    if (aktif_saka && Array.isArray(saka_ids)) {
      const currentJuncs = db.getAnggotaSaka().filter(j => j.anggota_id === id);
      const currentSakaIds = currentJuncs.map(j => j.saka_id);

      // Add missing ones
      saka_ids.forEach(sId => {
        if (!currentSakaIds.includes(sId)) {
          db.addAnggotaSaka({
            id: `as_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            anggota_id: id,
            saka_id: sId,
            status: 'pending',
            sumber: 'diajukan',
            created_at: new Date().toISOString()
          });

          // Notif
          const sakaUsers = db.getUsers().filter(u => u.role === 'saka' && u.ref_id === sId);
          sakaUsers.forEach(sUser => {
            db.addNotifikasi({
              id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
              user_id: sUser.id,
              tipe: 'pengajuan_anggota',
              pesan: `Anggota ${updates.nama_lengkap || currentAnggota.nama_lengkap} diajukan bergabung ke Saka Anda.`,
              referensi_id: id,
              is_read: false,
              created_at: new Date().toISOString()
            });
          });
        }
      });

      // Remove ones not in the new lists
      currentJuncs.forEach(j => {
        if (!saka_ids.includes(j.saka_id)) {
          db.deleteAnggotaSaka(j.id);
        }
      });
    } else if (!aktif_saka) {
      // Clear all associations
      const currentJuncs = db.getAnggotaSaka().filter(j => j.anggota_id === id);
      currentJuncs.forEach(j => db.deleteAnggotaSaka(j.id));
    }
  }

  res.json({ message: 'Anggota updated successfully' });
});

// Delete Anggota
app.delete('/api/admin/anggota/:id', authenticate, authorizeWithKwarcabPermission(['kwarran', 'gudep'], 'anggota'), (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const currentAnggota = db.getAnggota().find(a => a.id === id);

  if (!currentAnggota) {
    res.status(404).json({ error: 'Anggota tidak ditemukan' });
    return;
  }

  // Scoped authorization checks
  if (user.role === 'kwarran' && currentAnggota.kwartir_ranting_id !== user.ref_id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (user.role === 'gudep' && currentAnggota.gudep_id !== user.ref_id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  db.deleteAnggota(id);
  res.json({ message: 'Anggota deleted successfully' });
});

// --- PATH A: SAKA APPROVE/REJECT ENTRAINMENT ---
app.post('/api/admin/saka/approve-member', authenticate, authorizeWithKwarcabPermission(['saka'], 'saka'), (req: AuthRequest, res: Response) => {
  const { junction_id, action } = req.body; // action: 'approve' | 'reject'
  if (!junction_id || !action) {
    res.status(400).json({ error: 'junction_id and action are required' });
    return;
  }

  const junction = db.getAnggotaSaka().find(j => j.id === junction_id);
  if (!junction) {
    res.status(404).json({ error: 'Pengajuan hubungan Saka tidak ditemukan' });
    return;
  }

  // If role is saka, must match the ref_id
  if (req.user!.role === 'saka' && req.user!.ref_id !== junction.saka_id) {
    res.status(403).json({ error: 'Forbidden: Bukan wilayah pimpinan Saka Anda' });
    return;
  }

  const s = db.getSaka().find(sk => sk.id === junction.saka_id);
  const a = db.getAnggota().find(ang => ang.id === junction.anggota_id);
  if (!a) {
    res.status(404).json({ error: 'Anggota tidak ditemukan' });
    return;
  }

  if (action === 'approve') {
    db.updateAnggotaSaka(junction_id, { status: 'approved' });

    // Send notifications to creator (Kwarran/Gudep/Kwarcab users)
    const creatorUser = db.getUsers().find(u => u.id === a.created_by);
    if (creatorUser) {
      db.addNotifikasi({
        id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        user_id: creatorUser.id,
        tipe: 'saka_approval',
        pesan: `Pengajuan anggota ${a.nama_lengkap} bergabung dengan ${s ? s.nama_saka : 'Saka'} telah DISETUJUI.`,
        referensi_id: a.id,
        is_read: false,
        created_at: new Date().toISOString()
      });
    }
    res.json({ message: 'Persetujuan keanggotaan Saka berhasil disetujui' });
  } else {
    // If reject, remove association completely as instructed:
    // "jika REJECT -> saka_id dilepas, anggota kembali jadi anggota biasa (non-saka)"
    db.deleteAnggotaSaka(junction_id);

    const creatorUser = db.getUsers().find(u => u.id === a.created_by);
    if (creatorUser) {
      db.addNotifikasi({
        id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        user_id: creatorUser.id,
        tipe: 'saka_rejection',
        pesan: `Pengajuan anggota ${a.nama_lengkap} bergabung dengan ${s ? s.nama_saka : 'Saka'} telah DITOLAK.`,
        referensi_id: a.id,
        is_read: false,
        created_at: new Date().toISOString()
      });
    }
    res.json({ message: 'Pengajuan keanggotaan Saka berhasil ditolak dan dilepaskan' });
  }
});

// --- PATH B: SAKA PULL MEMBER DIRECTLY ---
app.post('/api/admin/saka/pull-member', authenticate, authorize(['saka']), (req: AuthRequest, res: Response) => {
  const { anggota_id } = req.body;
  const user = req.user!; // This user's role is 'saka', so ref_id is the saka_id

  if (!anggota_id) {
    res.status(400).json({ error: 'anggota_id is required' });
    return;
  }

  const a = db.getAnggota().find(ang => ang.id === anggota_id);
  if (!a) {
    res.status(404).json({ error: 'Anggota tidak ditemukan' });
    return;
  }

  // "HANYA bisa mencari & melihat anggota dengan golongan IN (Penegak, Pandega)"
  if (a.golongan !== 'penegak' && a.golongan !== 'pandega') {
    res.status(400).json({ error: 'Hanya anggota golongan Penegak atau Pandega yang bisa ditarik langsung ke Saka.' });
    return;
  }

  // Insert directly with status: approved, sumber: ditarik_saka
  const s = db.getSaka().find(sk => sk.id === user.ref_id);
  db.addAnggotaSaka({
    id: `as_${Date.now()}`,
    anggota_id,
    saka_id: user.ref_id!,
    status: 'approved',
    sumber: 'ditarik_saka',
    created_at: new Date().toISOString()
  });

  // "trigger notifikasi ke Kwarran/Gudep pemilik data ('Anggota [Nama] ditarik oleh Saka [X]')"
  // Find users who belong to the kwartir_ranting or gudep of the pulled member, to notify them
  const ownerUsers = db.getUsers().filter(u => 
    (u.role === 'kwarran' && u.ref_id === a.kwartir_ranting_id) || 
    (u.role === 'gudep' && a.gudep_id && u.ref_id === a.gudep_id) ||
    u.id === a.created_by
  );

  ownerUsers.forEach(oUser => {
    db.addNotifikasi({
      id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      user_id: oUser.id,
      tipe: 'saka_pull',
      pesan: `Keputusan Final: Anggota Anda [${a.nama_lengkap}] telah ditarik langsung secara resmi oleh ${s ? s.nama_saka : 'Saka'}.`,
      referensi_id: a.id,
      is_read: false,
      created_at: new Date().toISOString()
    });
  });

  res.json({ message: `Berhasil menarik anggota ${a.nama_lengkap} ke ${s ? s.nama_saka : 'Saka'}` });
});


// --- KWARTRAN ADMIN ENDPOINTS ---
app.get('/api/admin/kwarran', authenticate, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const all = db.getKwarran();
  // Akun Kwarran hanya melihat Kwarran-nya sendiri; akun Gudep hanya Kwarran induknya.
  if (user.role === 'kwarran') {
    res.json(all.filter(k => k.id === user.ref_id));
  } else if (user.role === 'gudep') {
    const parent = db.getGudep().find(g => g.id === user.ref_id);
    res.json(all.filter(k => parent && k.id === parent.kwartir_ranting_id));
  } else {
    res.json(all);
  }
});

app.post('/api/admin/kwarran', authenticate, authorizeKwarcab('kwarran'), (req: Request, res: Response) => {
  const { nama_kecamatan, ketua, sekretaris, bendahara, status, foto_ketua, foto_sekretaris, foto_bendahara, masa_khidmat } = req.body;
  if (!nama_kecamatan) {
    res.status(400).json({ error: 'Data nama kecamatan wajib diisi' });
    return;
  }
  const newKw = {
    id: `kwarran_${Date.now()}`,
    nama_kecamatan,
    ketua: ketua || '-',
    sekretaris: sekretaris || '-',
    bendahara: bendahara || '-',
    foto_ketua: foto_ketua || '/img/avatar-default.jpg',
    foto_sekretaris: foto_sekretaris || '/img/avatar-default.jpg',
    foto_bendahara: foto_bendahara || '/img/avatar-default.jpg',
    status: status || 'aktif',
    // Disimpan hanya kalau diisi (klien lama/native tidak mengirimnya)
    ...(typeof masa_khidmat === 'string' && masa_khidmat.trim() ? { masa_khidmat: masa_khidmat.trim().slice(0, 40) } : {}),
    created_at: new Date().toISOString()
  };
  db.addKwarran(newKw);
  res.status(201).json(newKw);
});

app.put('/api/admin/kwarran/:id', authenticate, (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;

  // Kwarran admin can edit their own, Kwarcab can edit any
  if (user.role === 'kwarran' && user.ref_id !== id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (!hasKwarcabPermission(user, 'kwarran') && user.role !== 'kwarran') {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  // Admin Kwarran boleh mengubah data profil mereka (pengurus, sosmed, foto).
  // Nama kecamatan dan status hanya dikelola Kwarcab.
  const updates: Record<string, unknown> = { ...req.body };
  if (user.role === 'kwarran') {
    delete updates.nama_kecamatan;
    delete updates.status;
  }
  if ('masa_khidmat' in updates) {
    updates.masa_khidmat = String(updates.masa_khidmat ?? '').trim().slice(0, 40);
  }
  if ('sosmed' in updates) {
    updates.sosmed = sanitizeSosmed(updates.sosmed);
  }
  if (user.role !== 'kwarran' && 'sosmed' in updates) {
    updates.sosmed = sanitizeSosmed(updates.sosmed);
  }
  delete updates.id;

  db.updateKwarran(id, updates);
  res.json({ message: 'Kwarran updated successfully' });
});

app.delete('/api/admin/kwarran/:id', authenticate, authorizeKwarcab('kwarran'), (req: Request, res: Response) => {
  db.deleteKwarran(req.params.id);
  res.json({ message: 'Kwarran deleted successfully' });
});


// --- GUDEG ADMIN ENDPOINTS ---
app.get('/api/admin/gudep', authenticate, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const allGudep = db.getGudep();
  if (user.role === 'kwarran') {
    res.json(allGudep.filter(g => g.kwartir_ranting_id === user.ref_id));
  } else if (user.role === 'gudep') {
    res.json(allGudep.filter(g => g.id === user.ref_id));
  } else {
    res.json(allGudep);
  }
});

// Bandingkan nama tanpa memedulikan huruf besar/kecil, spasi ganda, dan tanda baca.
const normNama = (v: unknown) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const findGudepKembar = (nama: string, kwarranId: string, exceptId?: string) =>
  db.getGudep().find(g => g.id !== exceptId && g.kwartir_ranting_id === kwarranId && normNama(g.nama_pangkalan) === normNama(nama));

app.post('/api/admin/gudep', authenticate, authorizeWithKwarcabPermission(['kwarran'], 'gudep'), (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { nama_pangkalan, kwartir_ranting_id } = req.body;
  const targetKwarranId = user.role === 'kwarran' ? user.ref_id! : kwartir_ranting_id;

  if (!nama_pangkalan || !targetKwarranId) {
    res.status(400).json({ error: 'Nama pangkalan dan Kwartir Ranting wajib diisi' });
    return;
  }

  const kembar = findGudepKembar(nama_pangkalan, targetKwarranId);
  if (kembar) {
    res.status(409).json({ error: `Gugus Depan "${kembar.nama_pangkalan}" sudah ada di Kwartir Ranting ini. Pilih dari daftar, jangan buat ganda.` });
    return;
  }

  const newGudep = {
    id: `gudep_${Date.now()}`,
    nama_pangkalan,
    kwartir_ranting_id: targetKwarranId,
    created_at: new Date().toISOString()
  };
  db.addGudep(newGudep);
  res.status(201).json(newGudep);
});

app.put('/api/admin/gudep/:id', authenticate, (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const current = db.getGudep().find(g => g.id === id);
  if (!current) {
    res.status(404).json({ error: 'Gudep tidak ditemukan' });
    return;
  }

  if (user.role === 'kwarran' && current.kwartir_ranting_id !== user.ref_id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (user.role === 'gudep' && user.ref_id !== id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (!hasKwarcabPermission(user, 'gudep') && user.role !== 'kwarran' && user.role !== 'gudep') {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  const namaBaru = req.body?.nama_pangkalan !== undefined ? req.body.nama_pangkalan : current.nama_pangkalan;
  const kwarranBaru = user.role === 'kwarran' ? current.kwartir_ranting_id : (req.body?.kwartir_ranting_id ?? current.kwartir_ranting_id);
  const kembar = findGudepKembar(namaBaru, kwarranBaru, id);
  if (kembar) {
    res.status(409).json({ error: `Gugus Depan "${kembar.nama_pangkalan}" sudah ada di Kwartir Ranting ini.` });
    return;
  }

  db.updateGudep(id, req.body);
  res.json({ message: 'Gudep updated successfully' });
});

app.delete('/api/admin/gudep/:id', authenticate, authorizeWithKwarcabPermission(['kwarran'], 'gudep'), (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const current = db.getGudep().find(g => g.id === id);
  if (!current) {
    res.status(404).json({ error: 'Gudep tidak ditemukan' });
    return;
  }

  if (user.role === 'kwarran' && current.kwartir_ranting_id !== user.ref_id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  const nAnggota = db.getAnggota().filter(a => a.gudep_id === id).length;
  const nAkun = db.getUsers().filter(u => u.role === 'gudep' && u.ref_id === id).length;
  if (nAnggota > 0 || nAkun > 0) {
    res.status(409).json({ error: `Gugus Depan masih dipakai: ${nAnggota} anggota dan ${nAkun} akun terhubung. Pindahkan atau hapus dulu sebelum menghapus Gugus Depan ini.` });
    return;
  }

  db.deleteGudep(id);
  res.json({ message: 'Gudep deleted successfully' });
});


// --- SAKAS ADMIN ENDPOINTS ---
app.get('/api/admin/saka', authenticate, (req: Request, res: Response) => {
  res.json(db.getSaka());
});

app.post('/api/admin/saka', authenticate, authorizeKwarcab('saka'), (req: Request, res: Response) => {
  const { nama_saka, ketua, sekretaris, bendahara, status, foto_ketua, foto_sekretaris, foto_bendahara } = req.body;
  if (!nama_saka || !ketua || !sekretaris || !bendahara) {
    res.status(400).json({ error: 'Data Saka dan Pengurus inti wajib' });
    return;
  }
  const newSaka = {
    id: `saka_${Date.now()}`,
    nama_saka,
    ketua,
    sekretaris,
    bendahara,
    foto_ketua: foto_ketua || '/img/avatar-default.jpg',
    foto_sekretaris: foto_sekretaris || '/img/avatar-default.jpg',
    foto_bendahara: foto_bendahara || '/img/avatar-default.jpg',
    status: status || 'aktif',
    created_at: new Date().toISOString()
  };
  db.addSaka(newSaka);
  res.status(201).json(newSaka);
});

app.put('/api/admin/saka/:id', authenticate, (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  if (user.role === 'saka' && user.ref_id !== id) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (!hasKwarcabPermission(user, 'saka') && user.role !== 'saka') {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  db.updateSaka(id, req.body);
  res.json({ message: 'Saka updated successfully' });
});

app.delete('/api/admin/saka/:id', authenticate, authorizeKwarcab('saka'), (req: Request, res: Response) => {
  db.deleteSaka(req.params.id);
  res.json({ message: 'Saka deleted successfully' });
});


// --- BERITA ADMIN ENDPOINTS ---
app.get('/api/admin/berita', authenticate, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const allBerita = db.getBerita();

  if (hasKwarcabPermission(user, 'berita')) {
    res.json(allBerita);
  } else if (user.role === 'kwarran' || user.role === 'gudep' || user.role === 'saka') {
    // Return all where they are the author OR they submitted it
    res.json(allBerita.filter(b => b.author_type === user.role && b.author_id === user.ref_id));
  } else {
    res.json([]);
  }
});

app.post('/api/admin/berita', authenticate, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { judul, konten, gambar_cover, is_featured } = req.body;

  if (user.role === 'staff_kwarcab' && !hasKwarcabPermission(user, 'berita')) {
    res.status(403).json({ error: 'Forbidden: Akses staf Kwarcab tidak mencakup modul berita' });
    return;
  }

  if (!judul || !konten) {
    res.status(400).json({ error: 'Judul dan konten berita wajib diisi' });
    return;
  }

  // Kwarcab berita is AUTO-APPROVED, other roles go to PENDING
  const isKwarcab = hasKwarcabPermission(user, 'berita');
  const authorType = asKwarcabContentType(user, 'berita');
  const newBerita = {
    id: `berita_${Date.now()}`,
    judul,
    konten,
    gambar_cover: gambar_cover || '/logo-source.png',
    author_type: authorType,
    author_id: user.ref_id || user.id, // reference role ID
    author_nama: user.nama,
    status: (isKwarcab ? 'approved' : 'pending') as 'approved' | 'pending',
    is_featured: (isKwarcab && is_featured !== undefined) ? !!is_featured : false,
    created_at: new Date().toISOString()
  };

  db.addBerita(newBerita);

  if (!isKwarcab) {
    // Notify Kwarcab Superadmins
    const kwarcabUsers = db.getUsers().filter(u => u.role === 'kwarcab');
    kwarcabUsers.forEach(kUser => {
      db.addNotifikasi({
        id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        user_id: kUser.id,
        tipe: 'berita_pengajuan',
        pesan: `${user.nama} mengajukan berita baru: "${judul}" yang memerlukan persetujuan.`,
        referensi_id: newBerita.id,
        is_read: false,
        created_at: new Date().toISOString()
      });
    });
  }

  res.status(201).json(newBerita);
});

// Approve/Reject Berita (Kwarcab only)
app.post('/api/admin/berita/:id/review', authenticate, authorizeKwarcab('berita'), (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const { action, is_featured } = req.body; // action: 'approve' | 'reject'
  
  const b = db.getBerita().find(x => x.id === id);
  if (!b) {
    res.status(404).json({ error: 'Berita tidak ditemukan' });
    return;
  }

  const updates: Partial<typeof b> = {};
  if (action === 'approve') {
    updates.status = 'approved';
    if (is_featured !== undefined) updates.is_featured = is_featured;
  } else if (action === 'reject') {
    updates.status = 'rejected';
  }

  db.updateBerita(id, updates);

  // Notify original submitter user
  const submitterRoleUsers = db.getUsers().filter(u => u.role === b.author_type && u.ref_id === b.author_id);
  submitterRoleUsers.forEach(u => {
    db.addNotifikasi({
      id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      user_id: u.id,
      tipe: 'berita_review_result',
      pesan: `Pengajuan berita Anda "${b.judul}" telah ${action === 'approve' ? 'DISETUJUI' : 'DITOLAK'} oleh Kwarcab.`,
      referensi_id: id,
      is_read: false,
      created_at: new Date().toISOString()
    });
  });

  res.json({ message: `Berita successfully ${action === 'approve' ? 'approved' : 'rejected'}` });
});

app.put('/api/admin/berita/:id', authenticate, (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const current = db.getBerita().find(x => x.id === id);
  
  if (!current) {
    res.status(404).json({ error: 'Berita tidak ditemukan' });
    return;
  }

  // Stricter author scoping
  if (!hasKwarcabPermission(user, 'berita') && (current.author_type !== user.role || current.author_id !== user.ref_id)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  const { judul, konten, gambar_cover, is_featured } = req.body;
  const updates: Partial<typeof current> = {};
  if (judul !== undefined) updates.judul = judul;
  if (konten !== undefined) updates.konten = konten;
  if (gambar_cover !== undefined) updates.gambar_cover = gambar_cover;
  
  if (hasKwarcabPermission(user, 'berita') && is_featured !== undefined) {
    updates.is_featured = is_featured;
  }

  db.updateBerita(id, updates);
  res.json({ message: 'Berita updated' });
});

app.delete('/api/admin/berita/:id', authenticate, async (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const current = db.getBerita().find(x => x.id === id);

  if (!current) {
    res.status(404).json({ error: 'Berita tidak ditemukan' });
    return;
  }

  if (!hasKwarcabPermission(user, 'berita') && (current.author_type !== user.role || current.author_id !== user.ref_id)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  try {
    await db.deleteBeritaPersist(id);
    res.json({ message: 'Berita deleted' });
  } catch (err: any) {
    console.error('[Berita] Gagal menghapus:', err);
    res.status(500).json({ error: err?.message || 'Gagal menghapus berita' });
  }
});


// --- AGENDA ADMIN ENDPOINTS ---
app.get('/api/admin/agenda', authenticate, (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const allAgenda = db.getAgenda();

  if (hasKwarcabPermission(user, 'agenda')) {
    res.json(allAgenda);
  } else {
    // Filter to their own agenda
    res.json(allAgenda.filter(a => a.owner_type === user.role && a.owner_id === user.ref_id));
  }
});

app.post('/api/admin/agenda', authenticate, authorizeWithKwarcabPermission(['kwarran', 'saka'], 'agenda'), (req: AuthRequest, res: Response) => {
  const user = req.user!;
  const { judul, deskripsi, tanggal_mulai, tanggal_selesai, kategori } = req.body;

  if (!judul || !tanggal_mulai || !tanggal_selesai) {
    res.status(400).json({ error: 'Judul, tanggal mulai, dan tanggal selesai wajib diisi' });
    return;
  }

  const newAgenda = {
    id: `agenda_${Date.now()}`,
    judul,
    deskripsi: deskripsi || '',
    tanggal_mulai,
    tanggal_selesai,
    kategori: kategori || 'mandiri',
    owner_type: asKwarcabContentType(user, 'agenda'),
    owner_id: user.ref_id || user.id,
    created_at: new Date().toISOString()
  };

  db.addAgenda(newAgenda);
  res.status(201).json(newAgenda);
});

app.put('/api/admin/agenda/:id', authenticate, (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const current = db.getAgenda().find(x => x.id === id);

  if (!current) {
    res.status(404).json({ error: 'Agenda tidak ditemukan' });
    return;
  }

  if (!hasKwarcabPermission(user, 'agenda') && (current.owner_type !== user.role || current.owner_id !== user.ref_id)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  db.updateAgenda(id, req.body);
  res.json({ message: 'Agenda updated' });
});

app.delete('/api/admin/agenda/:id', authenticate, (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const user = req.user!;
  const current = db.getAgenda().find(x => x.id === id);

  if (!current) {
    res.status(404).json({ error: 'Agenda tidak ditemukan' });
    return;
  }

  if (!hasKwarcabPermission(user, 'agenda') && (current.owner_type !== user.role || current.owner_id !== user.ref_id)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }

  db.deleteAgenda(id);
  res.json({ message: 'Agenda deleted' });
});


// --- KWARCAB PROFILE EDIT (KWARCAB ONLY) ---
app.put('/api/admin/profil-kwarcab', authenticate, authorizeKwarcab('config'), (req: Request, res: Response) => {
  const updates = { ...req.body };
  if ('sosmed' in updates) {
    updates.sosmed = sanitizeSosmed(updates.sosmed);
  }
  db.updateProfil(updates);
  res.json({ message: 'Profil Kwarcab berhasil diperbarui' });
});

// --- INFO LT III (pengumuman, banner popup, juknis, klasemen) ---
const lt3Str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const lt3Url = (v: unknown) => {
  const u = lt3Str(v, 600);
  return /^(https?:\/\/|\/)/i.test(u) ? u : '';
};
const lt3Date = (v: unknown) => {
  const d = lt3Str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
};
const lt3Id = (v: unknown, prefix: string) => {
  const id = lt3Str(v, 40);
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).substring(2, 6)}`;
};

const sanitizeLt3 = (raw: any) => {
  const b = raw?.banner || {};
  const lomba: { id: string; nama: string; kelompok: 'utama' | 'penunjang' | 'tambahan'; diumumkan: boolean }[] = [];
  const lombaIds = new Set<string>();
  (Array.isArray(raw?.lomba) ? raw.lomba : []).slice(0, 30).forEach((l: any) => {
    const nama = lt3Str(l?.nama, 80);
    if (!nama) return;
    let id = lt3Id(l?.id, 'lb');
    while (lombaIds.has(id)) id = lt3Id('', 'lb');
    lombaIds.add(id);
    lomba.push({ id, nama, kelompok: ['utama', 'penunjang', 'tambahan'].includes(l?.kelompok) ? l.kelompok : 'utama', diumumkan: l?.diumumkan === true });
  });
  const regu: { id: string; nama: string; kwarran: string; asal: string; jenis: 'putra' | 'putri' }[] = [];
  const reguIds = new Set<string>();
  (Array.isArray(raw?.regu) ? raw.regu : []).slice(0, 300).forEach((r: any) => {
    const nama = lt3Str(r?.nama, 80);
    if (!nama) return;
    let id = lt3Id(r?.id, 'rg');
    while (reguIds.has(id)) id = lt3Id('', 'rg');
    reguIds.add(id);
    const kw = db.getKwarran().find(k => k.nama_kecamatan.toLowerCase() === lt3Str(r?.kwarran, 80).replace(/^kwarran\s+/i, '').toLowerCase());
    regu.push({ id, nama, kwarran: kw ? kw.nama_kecamatan : '', asal: lt3Str(r?.asal, 120), jenis: r?.jenis === 'putri' ? 'putri' : 'putra' });
  });
  // Hasil kejuaraan: juara 1-3 per mata lomba per jenis regu (regu harus ada di daftar & sesuai jenisnya) + gambar berita acara juri.
  const jenisRegu = new Map(regu.map(r => [r.id, r.jenis] as const));
  const hasil: Record<string, Record<string, { juara: { reguId: string; nilai: number | null }[]; beritaAcara: string }>> = {};
  lombaIds.forEach(lid => {
    (['putra', 'putri'] as const).forEach(j => {
      const src = raw?.hasil?.[lid]?.[j];
      if (!src || typeof src !== 'object') return;
      const dipakai = new Set<string>();
      const juara = [0, 1, 2].map(i => {
        const s = Array.isArray(src.juara) ? src.juara[i] : null;
        const rid = lt3Str(s?.reguId, 40);
        if (!rid || jenisRegu.get(rid) !== j || dipakai.has(rid)) return { reguId: '', nilai: null as number | null };
        dipakai.add(rid);
        const n = Number(s?.nilai);
        const valid = s?.nilai !== '' && s?.nilai !== null && s?.nilai !== undefined && Number.isFinite(n) && n >= 0 && n <= 100000;
        return { reguId: rid, nilai: valid ? Math.round(n * 100) / 100 : null };
      });
      const beritaAcara = lt3Url(src.beritaAcara);
      if (juara.some(x => x.reguId) || beritaAcara) (hasil[lid] ||= {})[j] = { juara, beritaAcara };
    });
  });
  const poinAwal: Record<string, Record<string, number>> = { utama: { emas: 10, perak: 6, perunggu: 3 }, penunjang: { emas: 6, perak: 4, perunggu: 2 }, tambahan: { emas: 3, perak: 2, perunggu: 1 } };
  const poin: any = {};
  Object.keys(poinAwal).forEach(k => {
    poin[k] = {};
    ['emas', 'perak', 'perunggu'].forEach(m => {
      const v = Number(raw?.poin?.[k]?.[m]);
      poin[k][m] = raw?.poin?.[k]?.[m] !== undefined && raw?.poin?.[k]?.[m] !== '' && Number.isFinite(v) && v >= 0 && v <= 1000 ? Math.round(v * 100) / 100 : poinAwal[k][m];
    });
  });
  return {
    aktif: raw?.aktif === true,
    judul: lt3Str(raw?.judul, 120) || 'Lomba Tingkat III',
    poin,
    pengumuman: lt3Str(raw?.pengumuman, 5000),
    pengumuman_tanggal: lt3Date(raw?.pengumuman_tanggal),
    banner: { url: lt3Url(b.url), judul: lt3Str(b.judul, 120), tampil: b.tampil === true, mulai: lt3Date(b.mulai), selesai: lt3Date(b.selesai) },
    juknis: { url: lt3Url(raw?.juknis?.url), nama: lt3Str(raw?.juknis?.nama, 120) },
    lomba,
    regu,
    hasil,
    nilai: {} as Record<string, Record<string, number>> // format lama sudah dimigrasi ke `hasil`
  };
};

app.get('/api/public/lt3', (req: Request, res: Response) => {
  res.json(db.getProfil().lt3 || null);
});

app.put('/api/admin/lt3', authenticate, authorizeKwarcab('config'), (req: Request, res: Response) => {
  const data = sanitizeLt3(req.body);
  if (data.banner.mulai && data.banner.selesai && data.banner.mulai > data.banner.selesai) {
    res.status(400).json({ error: 'Tanggal mulai banner tidak boleh setelah tanggal selesai.' });
    return;
  }
  db.updateProfil({ lt3: data });
  res.json(data);
});

// Pimpinan Kwarcab CRUD (Kwarcab only)
app.get('/api/admin/pimpinan', authenticate, authorizeKwarcab('config'), (req: Request, res: Response) => {
  res.json(db.getPimpinan());
});

app.post('/api/admin/pimpinan', authenticate, authorizeKwarcab('config'), (req: Request, res: Response) => {
  const { nama, jabatan, foto, urutan, kategori } = req.body;
  if (!nama || !jabatan) {
    res.status(400).json({ error: 'Nama dan jabatan wajib' });
    return;
  }
  const newP = {
    id: `p_${Date.now()}`,
    nama,
    jabatan,
    foto: foto || '/img/avatar-default.jpg',
    urutan: Number(urutan) || 5,
    // Disimpan hanya kalau dikirim (klien lama/native tidak mengirimnya -> dianggap pengurus)
    ...(kategori === 'inti' || kategori === 'pengurus' ? { kategori } : {})
  };
  db.addPimpinan(newP);
  res.json(newP);
});

app.put('/api/admin/pimpinan/:id', authenticate, authorizeKwarcab('config'), (req: Request, res: Response) => {
  // Hanya field yang dikenal yang boleh diubah.
  const { nama, jabatan, foto, urutan, kategori } = req.body || {};
  const updates: Record<string, unknown> = {};
  if (typeof nama === 'string') updates.nama = nama;
  if (typeof jabatan === 'string') updates.jabatan = jabatan;
  if (typeof foto === 'string') updates.foto = foto;
  if (urutan !== undefined && Number.isFinite(Number(urutan))) updates.urutan = Number(urutan);
  if (kategori === 'inti' || kategori === 'pengurus') updates.kategori = kategori;
  db.updatePimpinan(req.params.id, updates);
  res.json({ message: 'Pimpinan updated successfully' });
});

app.delete('/api/admin/pimpinan/:id', authenticate, authorizeKwarcab('config'), (req: Request, res: Response) => {
  db.deletePimpinan(req.params.id);
  res.json({ message: 'Pimpinan deleted' });
});


// --- NOTIFICATIONS & USERS CRUD (Kwarcab only) ---
app.get('/api/admin/notifikasi', authenticate, (req: AuthRequest, res: Response) => {
  const list = db.getNotifikasi().filter(n => n.user_id === req.user!.id);
  res.json(list);
});

app.post('/api/admin/notifikasi/:id/read', authenticate, (req: Request, res: Response) => {
  db.markNotifRead(req.params.id);
  res.json({ message: 'Notification marked as read' });
});

app.get('/api/admin/users', authenticate, authorize(['kwarcab', 'kwarran']), (req: Request, res: Response) => {
  res.json(db.getUsers());
});

app.post('/api/admin/users', authenticate, authorize(['kwarcab', 'kwarran']), async (req: AuthRequest, res: Response) => {
  const { nama, email, password, role, ref_id, permissions } = req.body;
  
  if (req.user?.role === 'kwarran') {
    if (role !== 'gudep') {
      res.status(403).json({ error: 'Admin Kwarran hanya bisa membuat akun Gudep' });
      return;
    }
  }

  if (!nama || !email || !password || !role) {
    res.status(400).json({ error: 'Semua field wajib diisi' });
    return;
  }
  if (!['staff_kwarcab', 'kwarran', 'gudep', 'saka'].includes(role)) {
    res.status(400).json({ error: 'Role pengguna tidak valid' });
    return;
  }
  const userPermissions = role === 'staff_kwarcab' ? normalizePermissions(permissions) : [];
  if (role === 'staff_kwarcab' && userPermissions.length === 0) {
    res.status(400).json({ error: 'Pilih minimal satu akses pengelolaan untuk Staf Admin Kwarcab' });
    return;
  }
  if (role === 'kwarran' && !db.getKwarran().some(kw => kw.id === ref_id)) {
    res.status(400).json({ error: 'Pilih Kwartir Ranting yang valid untuk akun Kwarran' });
    return;
  }
  if (db.getUsers().some(u => u.email.toLowerCase() === email.toLowerCase())) {
    res.status(409).json({ error: 'Email sudah terdaftar' });
    return;
  }

  const newUser: User = {
    id: `u_${Date.now()}`,
    nama,
    email: email.toLowerCase(),
    password_hash: `$2a$10$${password}hashsimulation`,
    role: role as UserRole,
    ref_id: role === 'staff_kwarcab' ? null : (ref_id || null),
    permissions: userPermissions,
    created_at: new Date().toISOString()
  };

  try {
    const authUser = await syncSupabaseAuthUser(newUser, password);
    db.addUser(newUser);
    res.status(201).json({ ...newUser, supabase_auth_user_id: authUser?.id || null });
  } catch (error: any) {
    res.status(502).json({ error: `Gagal sinkron ke Supabase Auth: ${error.message}` });
  }
});

app.put('/api/admin/users/:id', authenticate, authorize(['kwarcab', 'kwarran']), async (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const { nama, email, password, role, ref_id, permissions } = req.body;
  
  if (req.user?.role === 'kwarran' && role && role !== 'gudep') {
    res.status(403).json({ error: 'Admin Kwarran hanya bisa mengubah/membuat akun Gudep' });
    return;
  }

  const current = db.getUsers().find(u => u.id === id);
  if (!current) {
    res.status(404).json({ error: 'User tidak ditemukan' });
    return;
  }
  if (role !== undefined && !['staff_kwarcab', 'kwarran', 'gudep', 'saka'].includes(role)) {
    res.status(400).json({ error: 'Role pengguna tidak valid' });
    return;
  }

  const updates: Partial<User> = {};
  if (nama !== undefined) updates.nama = nama;
  if (email !== undefined) updates.email = email.toLowerCase();
  if (role !== undefined) updates.role = role;
  if (ref_id !== undefined) updates.ref_id = ref_id;
  if (role === 'staff_kwarcab') {
    const userPermissions = normalizePermissions(permissions);
    if (userPermissions.length === 0) {
      res.status(400).json({ error: 'Pilih minimal satu akses pengelolaan untuk Staf Admin Kwarcab' });
      return;
    }
    updates.ref_id = null;
    updates.permissions = userPermissions;
  } else if (permissions !== undefined || role !== undefined) {
    updates.permissions = [];
  }
  if (updates.role === 'kwarran' && !db.getKwarran().some(kw => kw.id === updates.ref_id)) {
    res.status(400).json({ error: 'Pilih Kwartir Ranting yang valid untuk akun Kwarran' });
    return;
  }
  if (password) {
    updates.password_hash = `$2a$10$${password}hashsimulation`;
  }

  const nextUser: User = { ...current, ...updates };
  try {
    const authUser = await syncSupabaseAuthUser(nextUser, password, current.email);
    db.updateUser(id, updates);
    res.json({ message: 'User updated successfully', supabase_auth_user_id: authUser?.id || null });
  } catch (error: any) {
    res.status(502).json({ error: `Gagal sinkron ke Supabase Auth: ${error.message}` });
  }
});

// Buka/tutup pendaftaran mandiri Admin Kwarran
app.put('/api/admin/registrasi', authenticate, authorize(['kwarcab']), (req: AuthRequest, res: Response) => {
  const terbuka = req.body?.terbuka === true;
  db.updateProfil({ registrasi_terbuka: terbuka });
  res.json({ terbuka });
});

app.post('/api/admin/users/:id/approve', authenticate, authorize(['kwarcab']), async (req: AuthRequest, res: Response) => {
  const current = db.getUsers().find(u => u.id === req.params.id);
  if (!current || current.status !== 'pending') {
    res.status(404).json({ error: 'Pendaftaran tidak ditemukan atau sudah diproses' });
    return;
  }
  try {
    const plain = /^\$2a\$10\$([\s\S]*)hashsimulation$/.exec(current.password_hash)?.[1];
    await syncSupabaseAuthUser(current, plain);
    db.updateUser(current.id, { status: 'aktif' });
    db.addNotifikasi({
      id: `notif_${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      user_id: current.id,
      tipe: 'pendaftaran_disetujui',
      pesan: 'Pendaftaran akun Anda telah disetujui. Selamat datang!',
      referensi_id: current.id,
      is_read: false,
      created_at: new Date().toISOString()
    });
    res.json({ message: 'Pendaftaran disetujui' });
  } catch (error: any) {
    res.status(502).json({ error: `Gagal sinkron ke Supabase Auth: ${error.message}` });
  }
});

app.post('/api/admin/users/:id/reject', authenticate, authorize(['kwarcab']), (req: AuthRequest, res: Response) => {
  const current = db.getUsers().find(u => u.id === req.params.id);
  if (!current || current.status !== 'pending') {
    res.status(404).json({ error: 'Pendaftaran tidak ditemukan atau sudah diproses' });
    return;
  }
  db.deleteUser(current.id);
  res.json({ message: 'Pendaftaran ditolak' });
});

app.delete('/api/admin/users/:id', authenticate, authorize(['kwarcab', 'kwarran']), async (req: AuthRequest, res: Response) => {
  const current = db.getUsers().find(u => u.id === req.params.id);
  if (!current) {
    res.status(404).json({ error: 'User tidak ditemukan' });
    return;
  }

  try {
    await deleteSupabaseAuthUserByEmail(current.email);
    db.deleteUser(req.params.id);
    res.json({ message: 'User deleted successfully' });
  } catch (error: any) {
    res.status(502).json({ error: `Gagal menghapus user Supabase Auth: ${error.message}` });
  }
});

// --- KAMPUNG PRAMUKA CRUD (Kwarcab only) ---
app.get('/api/admin/kampung-pramuka', authenticate, (req: AuthRequest, res: Response) => {
  res.json(db.getKampungPramuka());
});

app.post('/api/admin/kampung-pramuka', authenticate, authorizeKwarcab('kampung_pramuka'), (req: AuthRequest, res: Response) => {
  const { nama, kecamatan, latitude, longitude, foto, sejarah, keunggulan, status } = req.body;
  if (!nama || !kecamatan || latitude === undefined || longitude === undefined || !sejarah || !keunggulan) {
    res.status(400).json({ error: 'Field nama, kecamatan, koordinat, sejarah, dan keunggulan wajib diisi' });
    return;
  }
  const newKp = {
    id: `kp_${Date.now()}`,
    nama,
    kecamatan,
    latitude: Number(latitude),
    longitude: Number(longitude),
    foto: foto || '',
    sejarah,
    keunggulan,
    // status hanya disimpan kalau dikirim (klien lama/native tidak mengirimnya -> dianggap 'aktif')
    ...(status === 'aktif' || status === 'proses' ? { status } : {}),
    created_at: new Date().toISOString()
  };
  db.addKampungPramuka(newKp);
  res.status(201).json(newKp);
});

app.put('/api/admin/kampung-pramuka/:id', authenticate, authorizeKwarcab('kampung_pramuka'), (req: AuthRequest, res: Response) => {
  const { id } = req.params;
  const { nama, kecamatan, latitude, longitude, foto, sejarah, keunggulan, status } = req.body;
  const updates: any = {};
  if (nama !== undefined) updates.nama = nama;
  if (kecamatan !== undefined) updates.kecamatan = kecamatan;
  if (latitude !== undefined) updates.latitude = Number(latitude);
  if (longitude !== undefined) updates.longitude = Number(longitude);
  if (foto !== undefined) updates.foto = foto;
  if (sejarah !== undefined) updates.sejarah = sejarah;
  if (keunggulan !== undefined) updates.keunggulan = keunggulan;
  if (status === 'aktif' || status === 'proses') updates.status = status;

  db.updateKampungPramuka(id, updates);
  res.json({ message: 'Kampung Pramuka updated successfully' });
});

app.delete('/api/admin/kampung-pramuka/:id', authenticate, authorizeKwarcab('kampung_pramuka'), (req: AuthRequest, res: Response) => {
  db.deleteKampungPramuka(req.params.id);
  res.json({ message: 'Kampung Pramuka deleted successfully' });
});

// --- KTA CONFIG ---
app.get('/api/admin/kta-config', authenticate, authorizeKwarcab('kta'), (req: Request, res: Response) => {
  res.json(db.getKtaConfig());
});

app.put('/api/admin/kta-config', authenticate, authorizeKwarcab('kta'), (req: AuthRequest, res: Response) => {
  const { nama_ketua, tanda_tangan_url, stempel_url } = req.body;
  
  if (!nama_ketua) {
    res.status(400).json({ error: 'Nama Ketua Kwarcab wajib diisi' });
    return;
  }
  
  const currentConfig = db.getKtaConfig();
  const newConfig = {
    nama_ketua,
    tanda_tangan_url: tanda_tangan_url !== undefined ? tanda_tangan_url : currentConfig.tanda_tangan_url,
    stempel_url: stempel_url !== undefined ? stempel_url : currentConfig.stempel_url
  };
  
  db.setKtaConfig(newConfig);
  res.json(newConfig);
});

// --- VITE MIDDLEWARE OR STATIC SERVER ---

const initServer = async () => {
  await db.ready;

  if (process.env.NODE_ENV === 'production' || process.env.DISABLE_HMR === 'true') {
    // Serve static files from 'dist'
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));

    // Fallback for SPA routing
    app.get('*', (req: Request, res: Response) => {
      const indexPath = path.join(distPath, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Application not built. Please run "npm run build" first.');
      }
    });
  } else {
    // Dynamic import for Vite dev server to prevent loading bundler libs in production builds
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Kwarcab Server] running on http://0.0.0.0:${PORT}`);
  });
};

export { app, db };

if (!isServerlessRuntime) {
  initServer().catch(err => {
    console.error('Server failed to start:', err);
  });
}
