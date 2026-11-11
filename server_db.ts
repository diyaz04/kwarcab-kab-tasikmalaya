import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { 
  User, KwartirRanting, GugusDepan, SatuanKarya, 
  Anggota, AnggotaSaka, Berita, Agenda, 
  Notifikasi, PimpinanKwarcab, ProfilKwarcab, KampungPramuka, KtaConfig 
} from './src/types';

const IS_SERVERLESS_RUNTIME = process.env.NETLIFY === 'true'
  || process.env.NETLIFY_DEV === 'true'
  || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME)
  || Boolean(process.env.VERCEL);
const STORE_PATH = IS_SERVERLESS_RUNTIME
  ? path.join('/tmp', 'kwarcab-db-store.json')
  : path.join(process.cwd(), 'data', 'db_store.json');
// Bersihkan value env dari Vercel (spasi, kutip, trailing slash, path /rest/v1)
const cleanEnv = (v?: string): string => (v || '').trim().replace(/^['"]+|['"]+$/g, '').trim();
const cleanSupabaseUrl = (v?: string): string =>
  cleanEnv(v).replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '');

const SUPABASE_URL = cleanSupabaseUrl(process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL);
const SUPABASE_KEY = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY);

let supabaseInitError = '';
const buildSupabaseClient = (): SupabaseClient | null => {
  if (!SUPABASE_URL || !SUPABASE_KEY) return null;
  try {
    return createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false }
    });
  } catch (e: any) {
    // JANGAN crash saat import — kalau createClient throw di top-level, seluruh function Vercel mati (500 non-JSON)
    supabaseInitError = e?.message || String(e);
    console.error('[Database] createClient gagal (cek SUPABASE_URL):', supabaseInitError);
    return null;
  }
};

export const supabase: SupabaseClient | null = buildSupabaseClient();
export const isSupabaseConfigured = Boolean(supabase);
export const getSupabaseInitError = () => supabaseInitError;

export interface DbState {
  users: User[];
  kwartir_ranting: KwartirRanting[];
  gugus_depan: GugusDepan[];
  satuan_karya: SatuanKarya[];
  anggota: Anggota[];
  anggota_saka: AnggotaSaka[];
  berita: Berita[];
  agenda: Agenda[];
  notifikasi: Notifikasi[];
  pimpinan_kwarcab: PimpinanKwarcab[];
  profil_kwarcab: ProfilKwarcab[];
  kampung_pramuka: KampungPramuka[];
  kta_config: KtaConfig;
}

type ArrayTableName = Exclude<keyof DbState, 'kta_config'>;

const ARRAY_TABLES: ArrayTableName[] = [
  'users',
  'kwartir_ranting',
  'gugus_depan',
  'satuan_karya',
  'anggota',
  'anggota_saka',
  'berita',
  'agenda',
  'notifikasi',
  'pimpinan_kwarcab',
  'profil_kwarcab',
  'kampung_pramuka'
];

const DELETE_ORDER: ArrayTableName[] = [
  'notifikasi',
  'anggota_saka',
  'anggota',
  'berita',
  'agenda',
  'gugus_depan',
  'satuan_karya',
  'kwartir_ranting',
  'users',
  'pimpinan_kwarcab',
  'profil_kwarcab',
  'kampung_pramuka'
];

// Kolom tambahan hasil pengembangan bertahap. Dipakai pemeriksa struktur database (admin) untuk
// memberi tahu SQL apa yang masih perlu dijalankan di Supabase.
const EXPECTED_COLUMNS: Record<string, Record<string, string>> = {
  profil_kwarcab: {
    hero_mode: "TEXT DEFAULT 'dinamis'", banner_statis_url: "TEXT DEFAULT ''", sosmed: "JSONB DEFAULT '{}'::jsonb",
    ketua_kwarcab_nama: "TEXT DEFAULT ''", ketua_kwarcab_foto: "TEXT DEFAULT ''",
    ketua_harian_nama: "TEXT DEFAULT ''", ketua_harian_foto: "TEXT DEFAULT ''",
    sekretaris_nama: "TEXT DEFAULT ''", sekretaris_foto: "TEXT DEFAULT ''",
    bendahara_nama: "TEXT DEFAULT ''", bendahara_foto: "TEXT DEFAULT ''",
    ketua_pusdatin_nama: "TEXT DEFAULT ''", ketua_pusdatin_foto: "TEXT DEFAULT ''",
    registrasi_terbuka: 'BOOLEAN DEFAULT FALSE',
    lt3: "JSONB DEFAULT '{}'::jsonb"
  },
  pimpinan_kwarcab: { kategori: "TEXT DEFAULT 'pengurus'" },
  kwartir_ranting: { sosmed: "JSONB DEFAULT '{}'::jsonb", masa_khidmat: "TEXT DEFAULT ''" },
  kampung_pramuka: { status: "TEXT DEFAULT 'aktif'" },
  anggota: { is_pelatih: 'BOOLEAN DEFAULT FALSE', peran: "JSONB DEFAULT '[]'::jsonb", jenis_kelamin: 'TEXT' },
  users: { permissions: "JSONB DEFAULT '[]'::jsonb", foto: "TEXT DEFAULT ''", status: "TEXT DEFAULT 'aktif'" }
};

const DEFAULT_KTA_CONFIG: KtaConfig = {
  nama_ketua: 'H. Agus Ridallah, S.H., M.H., M.Pd.',
  tanda_tangan_url: '',
  stempel_url: ''
};

const DEFAULT_PROFIL: ProfilKwarcab = {
  id: 'profil_1',
  visi: 'Terwujudnya Kwartir Cabang Gerakan Pramuka Kabupaten Tasikmalaya yang Edukatif, Mandiri, Berkarakter, dan Unggul Menuju Kabupaten Tasikmalaya yang Religius Islami.',
  misi: '1. Meningkatkan kualitas pembinaan mental, spiritual, jasmani, dan moral anggota Gerakan Pramuka se-Kabupaten Tasikmalaya.\n2. Mengoptimalkan tata kelola organisasi kwartir secara modern, transparan, dan akuntabel.\n3. Meningkatkan kompetensi pembina, pelatih, dan pamong saka secara berkelanjutan.\n4. Menyelenggarakan kegiatan kepramukaan yang inovatif, menarik, menantang, dan berbasis kearifan lokal.\n5. Memperkuat kolaborasi dengan pemerintah daerah, masyarakat, dan mitra gerakan kepramukaan dalam pembangunan pemuda.',
  sejarah: 'Gerakan Pramuka di Kabupaten Tasikmalaya memiliki sejarah panjang yang mengakar kuat sejak masa kepanduan sebelum kemerdekaan Indonesia. Melalui peleburan berbagai organisasi kepanduan pada tahun 1961 berdasarkan Keputusan Presiden No. 238 Tahun 1961, Kwartir Cabang Gerakan Pramuka Kabupaten Tasikmalaya resmi berdiri.\n\nSebagai salah satu kwartir cabang terbesar di wilayah Jawa Barat, Kwarcab Kabupaten Tasikmalaya secara konsisten melahirkan kader-kader pemimpin bangsa yang tangguh dan religius. Kantor Kwarcab Tasikmalaya yang saat ini berpusat di Singaparna terus menjadi episentrum pendidikan karakter non-formal bagi puluhan ribu peserta didik dari golongan Siaga, Penggalang, Penegak, hingga Pandega.',
  hero_mode: 'dinamis',
  banner_statis_url: 'https://images.unsplash.com/photo-1544644181-1484b3fdfc62?q=80&w=1600&auto=format&fit=crop',
  ketua_kwarcab_nama: 'H. Cecep Nurul Yakin, S.Pd., M.A.P.',
  ketua_kwarcab_foto: '',
  ketua_harian_nama: 'Drs. H. Ahmad Saefudin, M.Pd.',
  ketua_harian_foto: '',
  sekretaris_nama: 'Asep Supriadi, S.Sos.',
  sekretaris_foto: '',
  bendahara_nama: 'Hj. Neni Nuraeni, S.E.',
  bendahara_foto: '',
  ketua_pusdatin_nama: 'Dadan Wildan, S.Kom., M.Kom.',
  ketua_pusdatin_foto: ''
};


const DEFAULT_PIMPINAN: PimpinanKwarcab[] = [
  {
    id: 'p_1',
    nama: 'H. Cecep Nurul Yakin, S.Pd., M.A.P.',
    jabatan: 'Ketua Kwartir Cabang',
    foto: '',
    urutan: 1
  },
  {
    id: 'p_2',
    nama: 'Drs. H. Ahmad Saefudin, M.Pd.',
    jabatan: 'Ketua Harian',
    foto: '',
    urutan: 2
  },
  {
    id: 'p_3',
    nama: 'Yayat Ruhiyat, S.Pd., M.Si.',
    jabatan: 'Sekretaris Umum',
    foto: '',
    urutan: 3
  },
  {
    id: 'p_4',
    nama: 'Hj. Endah Nurhayati, S.E.',
    jabatan: 'Bendahara Umum',
    foto: '',
    urutan: 4
  }
];

const DEFAULT_KWARRAN: KwartirRanting[] = [
  {
    id: 'kwarran_1',
    nama_kecamatan: 'Cisayong',
    ketua: 'Kak H. Maman Budiman, M.Pd.',
    sekretaris: 'Kak Ade Sukmana, S.Pd.',
    bendahara: 'Kak Nenden Nurjanah, S.Pd.',
    foto_ketua: '',
    foto_sekretaris: '',
    foto_bendahara: '',
    status: 'aktif',
    created_at: '2026-01-10T00:00:00Z'
  },
  {
    id: 'kwarran_2',
    nama_kecamatan: 'Singaparna',
    ketua: 'Kak Dr. H. Tatang, M.Si.',
    sekretaris: 'Kak Dani Ramdani, S.Pd.',
    bendahara: 'Kak Imas Masriah, S.Ag.',
    foto_ketua: '',
    foto_sekretaris: '',
    foto_bendahara: '',
    status: 'aktif',
    created_at: '2026-01-15T00:00:00Z'
  },
  {
    id: 'kwarran_3',
    nama_kecamatan: 'Ciawi',
    ketua: 'Kak Drs. Agus Junaedi',
    sekretaris: 'Kak Hendra Wijaya, S.Pd.',
    bendahara: 'Kak Siti Jubaedah',
    foto_ketua: '',
    foto_sekretaris: '',
    foto_bendahara: '',
    status: 'transisi',
    created_at: '2026-02-01T00:00:00Z'
  },
  {
    id: 'kwarran_4',
    nama_kecamatan: 'Manonjaya',
    ketua: 'Kak H. Endang, S.Pd.',
    sekretaris: 'Kak Nanang, S.Pd.',
    bendahara: 'Kak Erna, S.Pd.',
    foto_ketua: '',
    foto_sekretaris: '',
    foto_bendahara: '',
    status: 'aktif',
    created_at: '2026-02-10T00:00:00Z'
  }
];

const DEFAULT_GUDEP: GugusDepan[] = [
  {
    id: 'gudep_1',
    nama_pangkalan: 'SMAN 1 Cisayong (Pangkalan Kian Santang - Dyah Pitaloka)',
    kwartir_ranting_id: 'kwarran_1',
    created_at: '2026-01-12T00:00:00Z'
  },
  {
    id: 'gudep_2',
    nama_pangkalan: 'SMPN 1 Cisayong',
    kwartir_ranting_id: 'kwarran_1',
    created_at: '2026-01-14T00:00:00Z'
  },
  {
    id: 'gudep_3',
    nama_pangkalan: 'SMAN 1 Singaparna',
    kwartir_ranting_id: 'kwarran_2',
    created_at: '2026-01-20T00:00:00Z'
  },
  {
    id: 'gudep_4',
    nama_pangkalan: 'MAN 2 Tasikmalaya (Singaparna)',
    kwartir_ranting_id: 'kwarran_2',
    created_at: '2026-01-22T00:00:00Z'
  }
];

const DEFAULT_SAKA: SatuanKarya[] = [
  {
    id: 'saka_1',
    nama_saka: 'Saka Bhayangkara',
    ketua: 'Kak AKP H. Subarna (Polres Tasikmalaya)',
    sekretaris: 'Kak Bripka Heri, S.H.',
    bendahara: 'Kak Rina Marlina',
    foto_ketua: '',
    foto_sekretaris: '',
    foto_bendahara: '',
    status: 'aktif',
    created_at: '2026-01-10T00:00:00Z'
  },
  {
    id: 'saka_2',
    nama_saka: 'Saka Bakti Husada',
    ketua: 'Kak Dr. H. Heru (Dinas Kesehatan)',
    sekretaris: 'Kak Ns. Dian, S.Kep.',
    bendahara: 'Kak Lilis Herawati, S.ST.',
    foto_ketua: '',
    foto_sekretaris: '',
    foto_bendahara: '',
    status: 'aktif',
    created_at: '2026-01-12T00:00:00Z'
  },
  {
    id: 'saka_3',
    nama_saka: 'Saka Wira Kartika',
    ketua: 'Kak Mayor Inf. Sugeng (Kodim 0612)',
    sekretaris: 'Kak Serma Jajang',
    bendahara: 'Kak Astri Rahayu',
    foto_ketua: '',
    foto_sekretaris: '',
    foto_bendahara: '',
    status: 'aktif',
    created_at: '2026-01-15T00:00:00Z'
  },
  {
    id: 'saka_4',
    nama_saka: 'Saka Wanabakti',
    ketua: 'Kak H. Wahyu (Perhutani Tasikmalaya)',
    sekretaris: 'Kak Irwan, S.Hut.',
    bendahara: 'Kak Linda, S.E.',
    foto_ketua: '',
    foto_sekretaris: '',
    foto_bendahara: '',
    status: 'transisi',
    created_at: '2026-01-20T00:00:00Z'
  }
];

const DEFAULT_USERS: User[] = [
  {
    id: 'u_1',
    nama: 'Admin Kwarcab Tasikmalaya',
    email: 'admin@kwarcabtasik.id',
    password_hash: '$2a$10$tasikmalayasecretpasswordhashsimulation', // We can simulate login simply with raw comparison or mock hashes
    role: 'kwarcab',
    ref_id: null,
    created_at: '2026-01-01T00:00:00Z'
  },
  {
    id: 'u_2',
    nama: 'Kak Maman (Cisayong)',
    email: 'cisayong@kwarcabtasik.id',
    password_hash: '$2a$10$cisayongsecretpasswordhashsimulation',
    role: 'kwarran',
    ref_id: 'kwarran_1',
    created_at: '2026-01-10T00:00:00Z'
  },
  {
    id: 'u_3',
    nama: 'Pembina SMAN 1 Cisayong',
    email: 'gudep_sma1@kwarcabtasik.id',
    password_hash: '$2a$10$gudep1secretpasswordhashsimulation',
    role: 'gudep',
    ref_id: 'gudep_1',
    created_at: '2026-01-12T00:00:00Z'
  },
  {
    id: 'u_4',
    nama: 'Pamong Saka Bhayangkara',
    email: 'bhayangkara@kwarcabtasik.id',
    password_hash: '$2a$10$bhayankarasecretpasswordhashsimulation',
    role: 'saka',
    ref_id: 'saka_1',
    created_at: '2026-01-10T00:00:00Z'
  },
  {
    id: 'u_5',
    nama: 'Pamong Saka Bakti Husada',
    email: 'husada@kwarcabtasik.id',
    password_hash: '$2a$10$husadasecretpasswordhashsimulation',
    role: 'saka',
    ref_id: 'saka_2',
    created_at: '2026-01-12T00:00:00Z'
  }
];

// Sengaja kosong: berita contoh TIDAK boleh di-seed. Di serverless (/tmp kosong saat cold start) atau
// saat Supabase belum tersambung, state awal berasal dari default ini — kalau berisi berita contoh,
// berita yang sudah dihapus admin akan muncul lagi di hero landing page.
const DEFAULT_BERITA: Berita[] = [];

const DEFAULT_AGENDA: Agenda[] = [
  {
    id: 'agenda_1',
    judul: 'Karya Bakti Lebaran & Pos Pengamanan Pramuka Kwarcab Tasikmalaya 2026',
    deskripsi: 'Partisipasi seluruh anggota Pramuka Penegak, Pandega, Saka Bhayangkara, dan Saka Bakti Husada dalam membantu pengamanan lalu lintas dan posko kesehatan mudik lebaran di jalur lingkar Gentong dan Singaparna.',
    tanggal_mulai: '2026-04-12',
    tanggal_selesai: '2026-04-20',
    kategori: 'mandiri',
    owner_type: 'kwarcab',
    owner_id: 'u_1',
    created_at: '2026-03-15T00:00:00Z'
  },
  {
    id: 'agenda_2',
    judul: 'Pengiriman Kontingen Kwarcab Tasikmalaya ke Raimuna Nasional XIII 2026',
    deskripsi: 'Pelepasan resmi dan pemberangkatan kontingen cabang terbaik Kabupaten Tasikmalaya untuk mengikuti Raimuna Nasional XIII di Bumi Perkemahan Cibubur, Jakarta.',
    tanggal_mulai: '2026-08-14',
    tanggal_selesai: '2026-08-21',
    kategori: 'partisipasi_nasional',
    owner_type: 'kwarcab',
    owner_id: 'u_1',
    created_at: '2026-05-10T00:00:00Z'
  },
  {
    id: 'agenda_3',
    judul: 'Lomba Tingkat III (LT-III) Penggalang Kwarcab Tasikmalaya',
    deskripsi: 'Pertemuan dan perlombaan regu penggalang terbaik utusan tiap Kwartir Ranting se-Kabupaten Tasikmalaya untuk merebut tiket mewakili cabang ke LT-IV tingkat Daerah Jawa Barat.',
    tanggal_mulai: '2026-07-15',
    tanggal_selesai: '2026-07-19',
    kategori: 'mandiri',
    owner_type: 'kwarcab',
    owner_id: 'u_1',
    created_at: '2026-06-01T00:00:00Z'
  }
];

const DEFAULT_ANGGOTA: Anggota[] = [
  {
    id: 'ang_1',
    nama_lengkap: 'Ahmad Fauzi',
    tempat_lahir: 'Tasikmalaya',
    tanggal_lahir: '2008-08-15',
    golongan: 'penegak',
    tingkatan: 'Bantara',
    alamat_asal: 'Kp. Sindangsari RT 02 RW 05, Desa Cisayong, Kecamatan Cisayong',
    pangkalan: 'SMAN 1 Cisayong',
    kwartir_ranting_id: 'kwarran_1',
    gudep_id: 'gudep_1',
    created_by: 'u_2',
    created_at: '2026-02-15T08:00:00Z'
  },
  {
    id: 'ang_2',
    nama_lengkap: 'Siti Rahmawati',
    tempat_lahir: 'Tasikmalaya',
    tanggal_lahir: '2009-04-12',
    golongan: 'penegak',
    tingkatan: 'Laksana',
    alamat_asal: 'Jl. Raya Singaparna No. 45, Singaparna',
    pangkalan: 'SMAN 1 Singaparna',
    kwartir_ranting_id: 'kwarran_2',
    gudep_id: 'gudep_3',
    created_by: 'u_1',
    created_at: '2026-02-20T10:00:00Z'
  },
  {
    id: 'ang_3',
    nama_lengkap: 'Dadan Wildan',
    tempat_lahir: 'Tasikmalaya',
    tanggal_lahir: '2007-11-22',
    golongan: 'pandega',
    tingkatan: 'Pandega',
    alamat_asal: 'Kp. Cikiray RT 04 RW 01, Desa Singaparna',
    pangkalan: 'Masyarakat Umum Singaparna',
    kwartir_ranting_id: 'kwarran_2',
    gudep_id: null,
    created_by: 'u_1',
    created_at: '2026-03-01T11:00:00Z'
  },
  {
    id: 'ang_4',
    nama_lengkap: 'Rizki Aditya',
    tempat_lahir: 'Tasikmalaya',
    tanggal_lahir: '2015-05-10',
    golongan: 'siaga',
    tingkatan: 'Bantu',
    alamat_asal: 'Kp. Cantigi, Cisayong',
    pangkalan: 'SDN 1 Cisayong',
    kwartir_ranting_id: 'kwarran_1',
    gudep_id: null,
    created_by: 'u_2',
    created_at: '2026-03-05T09:00:00Z'
  },
  {
    id: 'ang_5',
    nama_lengkap: 'Budi Santoso',
    tempat_lahir: 'Tasikmalaya',
    tanggal_lahir: '2008-01-20',
    golongan: 'penegak',
    tingkatan: 'Bantara',
    alamat_asal: 'Desa Ciawi, Kecamatan Ciawi',
    pangkalan: 'SMAN 1 Ciawi',
    kwartir_ranting_id: 'kwarran_3',
    gudep_id: null,
    created_by: 'u_1',
    created_at: '2026-03-10T14:00:00Z'
  }
];

const DEFAULT_ANGGOTA_SAKA: AnggotaSaka[] = [
  {
    id: 'as_1',
    anggota_id: 'ang_1',
    saka_id: 'saka_1',
    status: 'approved',
    sumber: 'diajukan',
    created_at: '2026-03-15T00:00:00Z'
  },
  {
    id: 'as_2',
    anggota_id: 'ang_2',
    saka_id: 'saka_2',
    status: 'pending',
    sumber: 'diajukan',
    created_at: '2026-04-01T00:00:00Z'
  }
];

const DEFAULT_NOTIFIKASI: Notifikasi[] = [
  {
    id: 'notif_1',
    user_id: 'u_1',
    tipe: 'berita_pengajuan',
    pesan: 'Saka Bakti Husada mengajukan berita baru: "Pengajuan Agenda Sehat Bersama Saka Bakti Husada Tasikmalaya"',
    referensi_id: 'berita_4',
    is_read: false,
    created_at: '2026-07-05T01:00:00Z'
  }
];

const DEFAULT_KAMPUNG_PRAMUKA: KampungPramuka[] = [
  {
    id: 'kp_1',
    nama: 'Kampung Pramuka Cisayong',
    kecamatan: 'Cisayong',
    latitude: -7.2858,
    longitude: 108.1472,
    foto: 'https://images.unsplash.com/photo-1504280390367-361c6d9f38f4?q=80&w=800,https://images.unsplash.com/photo-1473448912268-2022ce9509d8?q=80&w=800',
    sejarah: 'Kampung Pramuka Cisayong dirintis sejak pertengahan tahun 2024 sebagai kolaborasi strategis antara Kwartir Cabang Tasikmalaya dan Pemerintah Desa Cisayong. Kawasan ini didedikasikan untuk membangun desa wisata yang mengintegrasikan nilai-nilai kepramukaan, kemandirian pemuda, serta pelestarian lingkungan hidup dan agrobisnis pedesaan.',
    keunggulan: 'Bumi perkemahan mandiri bernuansa pinus, perkebunan organik terpadu yang dikelola pramuka penegak, pengolahan limbah organik berbasis maggot, dan kegiatan berkala edukasi konservasi air.',
    created_at: '2026-01-10T00:00:00Z'
  },
  {
    id: 'kp_2',
    nama: 'Kampung Pramuka Singaparna',
    kecamatan: 'Singaparna',
    latitude: -7.3508,
    longitude: 108.1122,
    foto: 'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?q=80&w=800,https://images.unsplash.com/photo-1576091160550-2173dba999ef?q=80&w=800',
    sejarah: 'Kampung Pramuka Singaparna didirikan pada tahun 2025 dengan fokus utama pada pemberdayaan ekonomi kreatif remaja dan penguasaan IPTEK kepramukaan. Lokasi ini menjadi inkubator bisnis anyaman bambu dan media kreatif bagi pramuka golongan penegak dan pandega se-Singaparna.',
    keunggulan: 'Sentra pelatihan kerajinan anyaman bambu modern, ruang kreasi digital pemuda, kemitraan program gizi posyandu remaja, dan jaringan kewirausahaan mandiri.',
    created_at: '2026-02-15T00:00:00Z'
  }
];

function createDefaultState(): DbState {
  return {
    users: DEFAULT_USERS,
    kwartir_ranting: DEFAULT_KWARRAN,
    gugus_depan: DEFAULT_GUDEP,
    satuan_karya: DEFAULT_SAKA,
    anggota: DEFAULT_ANGGOTA,
    anggota_saka: DEFAULT_ANGGOTA_SAKA,
    berita: DEFAULT_BERITA,
    agenda: DEFAULT_AGENDA,
    notifikasi: DEFAULT_NOTIFIKASI,
    pimpinan_kwarcab: DEFAULT_PIMPINAN,
    profil_kwarcab: [DEFAULT_PROFIL],
    kampung_pramuka: DEFAULT_KAMPUNG_PRAMUKA,
    kta_config: DEFAULT_KTA_CONFIG
  };
}

export class DatabaseSim {
  private state: DbState;
  private syncTimer: NodeJS.Timeout | null = null;
  private supabaseConnected = false;
  private supabaseLastError = '';
  public ready: Promise<void>;

  constructor() {
    this.state = this.load();
    this.ready = this.bootstrapSupabase();
  }

  private load(): DbState {
    try {
      if (fs.existsSync(STORE_PATH)) {
        const raw = fs.readFileSync(STORE_PATH, 'utf-8');
        const parsed = JSON.parse(raw);
        let modified = false;
        if (!parsed.kampung_pramuka) {
          parsed.kampung_pramuka = DEFAULT_KAMPUNG_PRAMUKA;
          modified = true;
        }
        if (!parsed.kta_config) {
          parsed.kta_config = DEFAULT_KTA_CONFIG;
          modified = true;
        }
        if (modified) {
          try { fs.writeFileSync(STORE_PATH, JSON.stringify(parsed, null, 2), 'utf-8'); } catch (_) {}
        }
        return parsed;
      }
    } catch (e) {
      console.error('Error loading database, reinitializing...', e);
    }

    const defaultState: DbState = createDefaultState();

    // Try to persist to disk, but don't crash if the filesystem is read-only
    try {
      const dir = path.dirname(STORE_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(STORE_PATH, JSON.stringify(defaultState, null, 2), 'utf-8');
    } catch (e) {
      console.warn('[Database] Could not persist default state to disk (read-only fs?):', e);
    }

    return defaultState;
  }

  private async bootstrapSupabase(): Promise<void> {
    if (!supabase) {
      console.log('[Database] Supabase env not configured; using local JSON store.');
      return;
    }

    try {
      await this.pullFromSupabase('bootstrap');
      const baseV = await this.readRemoteVersions();
      if (baseV) {
        this.tableVersion = { ...baseV };
        this.versionBaseline = true;
      }
      await this.flushToSupabase();
      this.persistLocalOnly();
      this.supabaseConnected = true;
      this.supabaseLastError = '';
      console.log('[Database] Supabase integration ready.');
    } catch (e: any) {
      this.supabaseConnected = false;
      this.supabaseLastError = e?.message || String(e);
      console.error('[Database] Supabase bootstrap failed; continuing with local JSON store.', e);
    }
  }

  public isSupabaseConnected(): boolean {
    return this.supabaseConnected;
  }

  public getSupabaseLastError(): string {
    return this.supabaseLastError;
  }

  // mode 'bootstrap': DB Supabase kosong total (belum ada user) => pakai data default lokal lalu di-seed.
  // Selain itu SELALU ikuti isi Supabase apa adanya (termasuk tabel kosong), supaya data yang
  // sudah dihapus tidak "hidup lagi" dari data default.
  private async fetchAllTableRows(table: string): Promise<any[]> {
    if (!supabase) return [];
    const PAGE_SIZE = 1000;
    const allRows: any[] = [];
    let from = 0;
    while (true) {
      const { data, error } = await supabase
        .from(table)
        .select('*')
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(`${table}: ${error.message}`);
      if (!data || data.length === 0) break;
      allRows.push(...data);
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }
    return allRows;
  }

  private async fetchAllTableIds(table: string): Promise<string[]> {
    if (!supabase) return [];
    const PAGE_SIZE = 1000;
    const allIds: string[] = [];
    let from = 0;
    while (true) {
      const { data, error } = await supabase
        .from(table)
        .select('id')
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(`${table} select ids: ${error.message}`);
      if (!data || data.length === 0) break;
      allIds.push(...data.map((r: any) => r.id));
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }
    return allIds;
  }

  private async pullFromSupabase(
    mode: 'bootstrap' | 'refresh' = 'bootstrap',
    tables: ArrayTableName[] = ARRAY_TABLES,
    includeKta = true
  ): Promise<void> {
    if (!supabase) return;
    if (mode === 'bootstrap') this.lastFullPullAt = Date.now();

    const remote = {} as Record<ArrayTableName, any[]>;
    const [results, ktaResult] = await Promise.all([
      Promise.all(tables.map(table => this.fetchAllTableRows(table))),
      includeKta
        ? supabase.from('kta_config')
            .select('nama_ketua,tanda_tangan_url,stempel_url')
            .eq('id', 'kta_1')
            .limit(1)
        : Promise.resolve(null)
    ]);
    tables.forEach((table, i) => {
      remote[table] = results[i] || [];
    });

    const freshDb = mode === 'bootstrap' && tables.includes('users') && remote.users.length === 0;
    for (const table of tables) {
      // Hash dicatat dari isi Supabase, supaya data default yang belum ada di Supabase tetap terdeteksi
      // "berubah" dan ikut di-seed saat flush.
      this.tableHash[table] = this.hashRows(remote[table]);
      if (freshDb && remote[table].length === 0) continue; // biarkan default untuk di-seed
      if (table === 'profil_kwarcab' && remote[table].length === 0) continue; // profil harus selalu ada
      (this.state[table] as any[]) = remote[table];
    }

    if (ktaResult) {
      const { data: ktaRows, error: ktaError } = ktaResult;
      if (ktaError) throw new Error(`kta_config: ${ktaError.message}`);
      if (ktaRows && ktaRows.length > 0) {
        this.state.kta_config = {
          nama_ketua: ktaRows[0].nama_ketua || DEFAULT_KTA_CONFIG.nama_ketua,
          tanda_tangan_url: ktaRows[0].tanda_tangan_url || '',
          stempel_url: ktaRows[0].stempel_url || ''
        };
        this.ktaHash = this.hashRows([this.state.kta_config]);
      } else {
        this.ktaHash = '';
      }
    }
  }

  // ---- Pelacakan perubahan per tabel (hemat transfer Supabase) ----
  // tableHash: isi tabel terakhir yang diketahui sama dengan Supabase. Beda dengan state sekarang = ada perubahan lokal.
  // tableVersion: versi tabel (dari tabel sync_state di Supabase) yang sudah dimuat instance ini.
  private tableHash: Partial<Record<ArrayTableName, string>> = {};
  private ktaHash = '';
  private tableVersion: Record<string, string> = {};
  private versionBaseline = false;
  private versioningOffUntil = 0;

  private hashRows(rows: any[]): string {
    return crypto.createHash('md5').update(JSON.stringify(rows)).digest('hex');
  }

  // Baca versi tiap tabel. null = tabel sync_state belum ada / gagal dibaca -> pakai cara lama (tarik semua).
  private async readRemoteVersions(): Promise<Record<string, string> | null> {
    if (!supabase) return null;
    if (Date.now() < this.versioningOffUntil) return null;
    const { data, error } = await supabase.from('sync_state').select('table_name,version');
    if (error) {
      // Tabel belum dibuat: jangan bebani Supabase dengan cek berulang, coba lagi 5 menit lagi.
      this.versioningOffUntil = Date.now() + 5 * 60 * 1000;
      return null;
    }
    const map: Record<string, string> = {};
    (data || []).forEach((r: any) => { map[r.table_name] = String(r.version); });
    return map;
  }

  private async bumpVersions(names: string[]): Promise<void> {
    if (!supabase || names.length === 0 || Date.now() < this.versioningOffUntil) return;
    const version = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const { error } = await supabase
      .from('sync_state')
      .upsert(names.map(n => ({ table_name: n, version })), { onConflict: 'table_name' });
    if (error) {
      this.versioningOffUntil = Date.now() + 5 * 60 * 1000;
      return;
    }
    names.forEach(n => { this.tableVersion[n] = version; });
  }

  private dirtyTables(): ArrayTableName[] {
    return ARRAY_TABLES.filter(t => this.hashRows(this.state[t] as any[]) !== this.tableHash[t]);
  }

  private lastRefreshAt = 0;
  // Data yang diisi/diubah langsung di Supabase (SQL editor, Table Editor) tidak menaikkan versi di sync_state,
  // jadi mode hemat tidak pernah melihatnya. Tarik ulang semua tabel secara berkala sebagai jaring pengaman.
  private lastFullPullAt = 0;
  private static readonly FULL_PULL_INTERVAL_MS = 2 * 60 * 1000;
  private refreshing: Promise<void> | null = null;

  // Serverless (Vercel): tiap instance punya memori sendiri & bisa basi. Sebelum melayani
  // request, muat ulang state dari Supabase (maxAgeMs = toleransi umur cache).
  public async refreshFromSupabase(maxAgeMs = 0): Promise<void> {
    if (!supabase || !this.supabaseConnected) return;
    if (this.refreshing) return this.refreshing;
    if (maxAgeMs > 0 && Date.now() - this.lastRefreshAt < maxAgeMs) return;

    this.refreshing = (async () => {
      try {
        const remoteV = await this.readRemoteVersions();
        const fullPullDue = Date.now() - this.lastFullPullAt > DatabaseSim.FULL_PULL_INTERVAL_MS;
        if (remoteV && this.versionBaseline && !fullPullDue) {
          // Mode hemat: hanya tarik tabel yang versinya berubah sejak terakhir dimuat.
          const staleNames = [...ARRAY_TABLES as string[], 'kta_config']
            .filter(n => (remoteV[n] || '') !== (this.tableVersion[n] || ''));
          if (staleNames.length > 0) {
            await this.pullFromSupabase(
              'refresh',
              staleNames.filter(n => n !== 'kta_config') as ArrayTableName[],
              staleNames.includes('kta_config')
            );
            staleNames.forEach(n => { this.tableVersion[n] = remoteV[n] || ''; });
          }
        } else {
          // Cara lama (sync_state belum ada) atau pertama kali versi tersedia: tarik semua sebagai dasar.
          await this.pullFromSupabase('refresh');
          this.lastFullPullAt = Date.now();
          if (remoteV) {
            this.tableVersion = { ...remoteV };
            this.versionBaseline = true;
          }
        }
        this.lastRefreshAt = Date.now();
      } catch (e: any) {
        // Gagal refresh: lanjut pakai state yang ada, jangan bikin request mati
        this.supabaseLastError = e?.message || String(e);
        console.error('[Database] Refresh dari Supabase gagal:', e);
      } finally {
        this.refreshing = null;
      }
    })();
    return this.refreshing;
  }

  // Tulis perubahan ke Supabase SEKARANG (dipakai serverless: function dibekukan begitu response
  // terkirim, jadi timer 150ms di queueSupabaseSync tidak pernah sempat jalan).
  public async syncNow(): Promise<string[]> {
    if (!supabase || !this.supabaseConnected) return [];
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    const errors = await this.flushToSupabase();
    if (this.lastFailedTables.length > 0) {
      // Perubahan yang ditolak Supabase dibuang dari memori, supaya tampilan tidak menunjukkan data
      // yang sebenarnya tidak tersimpan (dan tidak menggagalkan permintaan berikutnya).
      try {
        await this.pullFromSupabase('refresh', this.lastFailedTables);
      } catch (e) {
        console.error('[Database] Gagal memulihkan tabel setelah simpan gagal:', e);
      }
      this.lastFailedTables = [];
    }
    this.lastRefreshAt = Date.now();
    return errors;
  }

  private lastFailedTables: ArrayTableName[] = [];

  // Periksa kolom tambahan yang diperlukan aplikasi. Mengembalikan daftar yang belum ada beserta SQL perbaikannya.
  public async checkSchema(): Promise<{ ok: boolean; missing: Array<{ table: string; column: string; sql: string }>; syncState: boolean; error?: string }> {
    if (!supabase || !this.supabaseConnected) {
      return { ok: false, missing: [], syncState: false, error: 'Supabase belum tersambung.' };
    }
    const missing: Array<{ table: string; column: string; sql: string }> = [];
    const jobs: Array<Promise<void>> = [];
    for (const [table, cols] of Object.entries(EXPECTED_COLUMNS)) {
      for (const [column, type] of Object.entries(cols)) {
        jobs.push((async () => {
          const { error } = await supabase!.from(table).select(column).limit(1);
          if (error) missing.push({ table, column, sql: `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type};` });
        })());
      }
    }
    const ss = supabase.from('sync_state').select('table_name').limit(1).then(({ error }) => !error);
    await Promise.all(jobs);
    missing.sort((a, b) => (a.table + a.column).localeCompare(b.table + b.column));
    return { ok: missing.length === 0, missing, syncState: await ss };
  }

  // Coba sambungkan ulang ke Supabase kalau bootstrap sebelumnya gagal (mis. gangguan sesaat saat cold
  // start). Tanpa ini, instance serverless nyangkut selamanya di data lokal/default dan perubahan admin
  // (termasuk hapus berita) tidak pernah tersimpan ke Supabase.
  private lastReconnectAt = 0;
  public async reconnectIfNeeded(): Promise<void> {
    if (!supabase || this.supabaseConnected) return;
    if (Date.now() - this.lastReconnectAt < 5000) return;
    this.lastReconnectAt = Date.now();
    this.ready = this.bootstrapSupabase();
    await this.ready;
  }

  // Hapus berita: ubah state, simpan lokal, lalu hapus baris itu di Supabase secara langsung
  // (bukan lewat diff) dan BERHENTI dengan error kalau gagal, supaya admin tidak dikira sukses.
  public async deleteBeritaPersist(id: string): Promise<void> {
    this.state.berita = this.state.berita.filter(b => b.id !== id);
    this.persistLocalOnly();
    if (!supabase) return;
    if (!this.supabaseConnected) {
      throw new Error('Supabase belum tersambung, penghapusan belum tersimpan permanen. Coba lagi beberapa detik lagi.');
    }
    const { error } = await supabase.from('berita').delete().eq('id', id);
    if (error) throw new Error(`Gagal menghapus di Supabase: ${error.message}`);
    this.tableHash.berita = this.hashRows(this.state.berita);
    await this.bumpVersions(['berita']);
  }

  private persistLocalOnly(): void {
    try {
      const dir = path.dirname(STORE_PATH);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(STORE_PATH, JSON.stringify(this.state, null, 2), 'utf-8');
    } catch (e) {
      console.error('Error saving database state', e);
    }
  }

  private queueSupabaseSync(): void {
    if (!supabase) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      void this.flushToSupabase();
    }, 150);
  }

  // Kolom yang diketahui belum ada di tabel Supabase tertentu (agar tidak gagal berulang kali)
  private missingColumnsByTable: Record<string, { cols: Set<string>; checkedAt: number }> = {};

  private async upsertTableResilient(table: string, initialRows: any[]): Promise<void> {
    if (!supabase || initialRows.length === 0) return;

    const entry = this.missingColumnsByTable[table];
    // Reset cache per tabel setiap 10 menit jika pengguna baru saja menjalankan SQL di Supabase
    if (!entry || Date.now() - entry.checkedAt > 10 * 60 * 1000) {
      this.missingColumnsByTable[table] = { cols: new Set<string>(), checkedAt: Date.now() };
    }
    const missingSet = this.missingColumnsByTable[table].cols;

    const sanitizeRows = (rows: any[], missingCols: Set<string>) => {
      if (missingCols.size === 0) return rows;
      return rows.map(r => {
        const copy: Record<string, unknown> = { ...r };
        for (const col of missingCols) {
          delete copy[col];
        }
        return copy;
      });
    };

    // Pecah ke dalam chunk/batch (500 baris per request) agar aman dari statement timeout & payload limits
    const CHUNK_SIZE = 500;
    for (let c = 0; c < initialRows.length; c += CHUNK_SIZE) {
      const chunk = initialRows.slice(c, c + CHUNK_SIZE);
      let currentRows = sanitizeRows(chunk, missingSet);
      let maxRetries = 10;

      while (maxRetries > 0) {
        const { error } = await supabase.from(table).upsert(currentRows, { onConflict: 'id' });
        if (!error) {
          break;
        }

        // Deteksi error jika ada kolom yang belum ada di schema Supabase:
        // Contoh: "Could not find the 'sosmed' column of 'kwartir_ranting' in the schema cache"
        // Contoh: "column \"sosmed\" of relation \"kwartir_ranting\" does not exist"
        const msg = error.message || '';
        const match = msg.match(/Could not find the ['"]?([a-zA-Z0-9_]+)['"]? column/i)
          || msg.match(/column ['"]?([a-zA-Z0-9_]+)['"]? of relation/i)
          || msg.match(/column ['"]?([a-zA-Z0-9_]+)['"]? does not exist/i);

        if (match && match[1]) {
          const missingCol = match[1];
          console.warn(`[Database] Kolom '${missingCol}' belum ada di schema tabel Supabase '${table}'. Menyimpan tanpa kolom '${missingCol}' agar perubahan data tetap berhasil.`);
          missingSet.add(missingCol);
          currentRows = sanitizeRows(currentRows, missingSet);
          maxRetries--;
        } else {
          throw new Error(`${table} upsert: ${error.message}`);
        }
      }
    }
  }

  private async flushToSupabase(): Promise<string[]> {
    const errors: string[] = [];
    if (!supabase) return errors;

    const dirty = this.dirtyTables();
    const ktaDirty = this.hashRows([this.state.kta_config]) !== this.ktaHash;
    if (dirty.length === 0 && !ktaDirty) return errors;
    const failed = new Set<string>();
    this.lastFailedTables = [];

    // Fase 1: upsert. Tiap tabel dibungkus sendiri-sendiri — error di satu tabel (mis. kolom belum ada
    // di Supabase) TIDAK boleh menggagalkan tabel lain maupun fase penghapusan di bawah.
    await Promise.all(dirty.map(async table => {
      try {
        // Pengaman: baris ber-ID kembar dalam satu penyimpanan ditolak Postgres ("cannot affect row a second time"); ambil yang terakhir.
        const rows = [...new Map((this.state[table] as any[]).map(r => [r.id, r])).values()];
        if (rows.length > 0) {
          await this.upsertTableResilient(table, rows);
        }
      } catch (e: any) {
        failed.add(table);
        errors.push(e?.message || String(e));
      }
    }));

    if (ktaDirty) {
      try {
        const ktaRows = [{
          id: 'kta_1',
          ...this.state.kta_config,
          updated_at: new Date().toISOString()
        }];
        await this.upsertTableResilient('kta_config', ktaRows);
        this.ktaHash = this.hashRows([this.state.kta_config]);
      } catch (e: any) {
        errors.push(e?.message || String(e));
      }
    }

    // Fase 2: hapus baris di Supabase yang sudah tidak ada di state lokal (hanya untuk tabel yang berubah).
    const deleteTables = DELETE_ORDER.filter(t => dirty.includes(t));
    const remoteIds = await Promise.all(deleteTables.map(async table => {
      const ids = await this.fetchAllTableIds(table);
      return { table, ids };
    }));
    for (const { table, ids: remoteRows } of remoteIds) {
      try {
        const localIds = new Set((this.state[table] as any[]).map(row => row.id));
        const staleIds = (remoteRows || [])
          .filter((id: string) => !localIds.has(id));
        if (staleIds.length > 0) {
          const DEL_CHUNK = 100;
          for (let i = 0; i < staleIds.length; i += DEL_CHUNK) {
            const chunk = staleIds.slice(i, i + DEL_CHUNK);
            const { error: deleteError } = await supabase.from(table).delete().in('id', chunk);
            if (deleteError) throw new Error(`${table} delete stale: ${deleteError.message}`);
          }
        }
      } catch (e: any) {
        failed.add(table);
        errors.push(e?.message || String(e));
      }
    }

    this.lastFailedTables = [...failed] as ArrayTableName[];

    // Tabel yang berhasil tersimpan: catat hash baru & naikkan versinya agar instance lain memuat ulang.
    const okTables = dirty.filter(t => !failed.has(t));
    okTables.forEach(t => { this.tableHash[t] = this.hashRows(this.state[t] as any[]); });
    const bumped: string[] = [...okTables];
    if (ktaDirty && this.ktaHash === this.hashRows([this.state.kta_config])) bumped.push('kta_config');
    await this.bumpVersions(bumped);

    if (errors.length > 0) {
      this.supabaseLastError = errors.join(' | ');
      console.error('[Database] Supabase sync ada error:', errors);
    }
    return errors;
  }

  // Query ringan ke Supabase (dipakai keep-alive). true = berhasil.
  public async pingSupabase(): Promise<boolean> {
    if (!supabase) return false;
    try {
      const { error } = await supabase.from('profil_kwarcab').select('id').limit(1);
      return !error;
    } catch {
      return false;
    }
  }

  // ---- Cadangan data (untuk diunduh admin) ----
  public getBackupTableNames(): string[] {
    return [...ARRAY_TABLES as string[], 'kta_config'];
  }

  public getBackupTable(name: string): any[] | null {
    if (name === 'kta_config') return [this.state.kta_config];
    if (!(ARRAY_TABLES as string[]).includes(name)) return null;
    const rows = this.state[name as ArrayTableName] as any[];
    // Jangan sertakan hash password di berkas cadangan.
    return name === 'users' ? rows.map(({ password_hash, ...rest }: any) => rest) : rows;
  }

  public save(): void {
    this.persistLocalOnly();
    this.queueSupabaseSync();
  }

  // Users CRUD
  public getUsers(): User[] { return this.state.users; }
  public addUser(user: User): void { this.state.users.push(user); this.save(); }
  public updateUser(id: string, updates: Partial<User>): void {
    this.state.users = this.state.users.map(u => u.id === id ? { ...u, ...updates } : u);
    this.save();
  }
  public deleteUser(id: string): void {
    this.state.users = this.state.users.filter(u => u.id !== id);
    this.save();
  }

  // Kwartir Ranting CRUD
  public getKwarran(): KwartirRanting[] { return this.state.kwartir_ranting; }
  public addKwarran(kr: KwartirRanting): void { this.state.kwartir_ranting.push(kr); this.save(); }
  public updateKwarran(id: string, updates: Partial<KwartirRanting>): void {
    this.state.kwartir_ranting = this.state.kwartir_ranting.map(kr => kr.id === id ? { ...kr, ...updates } : kr);
    this.save();
  }
  public deleteKwarran(id: string): void {
    this.state.kwartir_ranting = this.state.kwartir_ranting.filter(kr => kr.id !== id);
    // Cascade delete gudep
    this.state.gugus_depan = this.state.gugus_depan.filter(gd => gd.kwartir_ranting_id !== id);
    this.save();
  }

  // Gugus Depan CRUD
  public getGudep(): GugusDepan[] { return this.state.gugus_depan; }
  public addGudep(gd: GugusDepan): void { this.state.gugus_depan.push(gd); this.save(); }
  public updateGudep(id: string, updates: Partial<GugusDepan>): void {
    this.state.gugus_depan = this.state.gugus_depan.map(gd => gd.id === id ? { ...gd, ...updates } : gd);
    this.save();
  }
  public deleteGudep(id: string): void {
    this.state.gugus_depan = this.state.gugus_depan.filter(gd => gd.id !== id);
    this.save();
  }

  // Satuan Karya CRUD
  public getSaka(): SatuanKarya[] { return this.state.satuan_karya; }
  public addSaka(sk: SatuanKarya): void { this.state.satuan_karya.push(sk); this.save(); }
  public updateSaka(id: string, updates: Partial<SatuanKarya>): void {
    this.state.satuan_karya = this.state.satuan_karya.map(sk => sk.id === id ? { ...sk, ...updates } : sk);
    this.save();
  }
  public deleteSaka(id: string): void {
    this.state.satuan_karya = this.state.satuan_karya.filter(sk => sk.id !== id);
    this.state.anggota_saka = this.state.anggota_saka.filter(as => as.saka_id !== id);
    this.save();
  }

  // Anggota CRUD
  public getAnggota(): Anggota[] { return this.state.anggota; }
  public addAnggota(a: Anggota): void { this.state.anggota.push(a); this.save(); }
  public addAnggotaBatch(list: Anggota[]): void {
    if (list.length === 0) return;
    for (let i = 0; i < list.length; i++) {
      this.state.anggota.push(list[i]);
    }
    this.save();
  }
  public updateAnggota(id: string, updates: Partial<Anggota>): void {
    this.state.anggota = this.state.anggota.map(a => a.id === id ? { ...a, ...updates } : a);
    this.save();
  }
  public deleteAnggota(id: string): void {
    this.state.anggota = this.state.anggota.filter(a => a.id !== id);
    this.state.anggota_saka = this.state.anggota_saka.filter(as => as.anggota_id !== id);
    this.save();
  }

  // Anggota Saka Junction CRUD
  public getAnggotaSaka(): AnggotaSaka[] { return this.state.anggota_saka; }
  public addAnggotaSaka(as: AnggotaSaka): void {
    // Check duplication
    const exists = this.state.anggota_saka.some(x => x.anggota_id === as.anggota_id && x.saka_id === as.saka_id);
    if (!exists) {
      this.state.anggota_saka.push(as);
      this.save();
    }
  }
  public updateAnggotaSaka(id: string, updates: Partial<AnggotaSaka>): void {
    this.state.anggota_saka = this.state.anggota_saka.map(as => as.id === id ? { ...as, ...updates } : as);
    this.save();
  }
  public deleteAnggotaSaka(id: string): void {
    this.state.anggota_saka = this.state.anggota_saka.filter(as => as.id !== id);
    this.save();
  }
  public removeAnggotaSakaRelation(anggotaId: string, sakaId: string): void {
    this.state.anggota_saka = this.state.anggota_saka.filter(as => !(as.anggota_id === anggotaId && as.saka_id === sakaId));
    this.save();
  }

  // Berita CRUD
  public getBerita(): Berita[] { return this.state.berita; }
  public addBerita(b: Berita): void { this.state.berita.push(b); this.save(); }
  public updateBerita(id: string, updates: Partial<Berita>): void {
    this.state.berita = this.state.berita.map(b => b.id === id ? { ...b, ...updates } : b);
    this.save();
  }
  public deleteBerita(id: string): void {
    this.state.berita = this.state.berita.filter(b => b.id !== id);
    this.save();
  }

  // Agenda CRUD
  public getAgenda(): Agenda[] { return this.state.agenda; }
  public addAgenda(ag: Agenda): void { this.state.agenda.push(ag); this.save(); }
  public updateAgenda(id: string, updates: Partial<Agenda>): void {
    this.state.agenda = this.state.agenda.map(ag => ag.id === id ? { ...ag, ...updates } : ag);
    this.save();
  }
  public deleteAgenda(id: string): void {
    this.state.agenda = this.state.agenda.filter(ag => ag.id !== id);
    this.save();
  }

  // Notifikasi CRUD
  public getNotifikasi(): Notifikasi[] { return this.state.notifikasi; }
  public addNotifikasi(n: Notifikasi): void { this.state.notifikasi.push(n); this.save(); }
  public markNotifRead(id: string): void {
    this.state.notifikasi = this.state.notifikasi.map(n => n.id === id ? { ...n, is_read: true } : n);
    this.save();
  }
  public deleteNotifikasi(id: string): void {
    this.state.notifikasi = this.state.notifikasi.filter(n => n.id !== id);
    this.save();
  }

  // Pimpinan Kwarcab CRUD
  public getPimpinan(): PimpinanKwarcab[] { return this.state.pimpinan_kwarcab; }
  public addPimpinan(p: PimpinanKwarcab): void { this.state.pimpinan_kwarcab.push(p); this.save(); }
  public updatePimpinan(id: string, updates: Partial<PimpinanKwarcab>): void {
    this.state.pimpinan_kwarcab = this.state.pimpinan_kwarcab.map(p => p.id === id ? { ...p, ...updates } : p);
    this.save();
  }
  public deletePimpinan(id: string): void {
    this.state.pimpinan_kwarcab = this.state.pimpinan_kwarcab.filter(p => p.id !== id);
    this.save();
  }

  // Profil Kwarcab CRUD
  public getProfil(): ProfilKwarcab { 
    if (this.state.profil_kwarcab.length === 0) {
      this.state.profil_kwarcab.push(DEFAULT_PROFIL);
      this.save();
    }
    return this.state.profil_kwarcab[0]; 
  }
  public updateProfil(updates: Partial<ProfilKwarcab>): void {
    if (this.state.profil_kwarcab.length === 0) {
      this.state.profil_kwarcab.push({ ...DEFAULT_PROFIL, ...updates });
    } else {
      this.state.profil_kwarcab[0] = { ...this.state.profil_kwarcab[0], ...updates };
    }
    this.save();
  }

  // Kampung Pramuka CRUD
  public getKampungPramuka(): KampungPramuka[] { 
    if (!this.state.kampung_pramuka) {
      this.state.kampung_pramuka = [];
    }
    return this.state.kampung_pramuka; 
  }
  public addKampungPramuka(kp: KampungPramuka): void { 
    if (!this.state.kampung_pramuka) {
      this.state.kampung_pramuka = [];
    }
    this.state.kampung_pramuka.push(kp); 
    this.save(); 
  }
  public updateKampungPramuka(id: string, updates: Partial<KampungPramuka>): void {
    if (!this.state.kampung_pramuka) {
      this.state.kampung_pramuka = [];
    }
    this.state.kampung_pramuka = this.state.kampung_pramuka.map(kp => kp.id === id ? { ...kp, ...updates } : kp);
    this.save();
  }
  public deleteKampungPramuka(id: string): void {
    if (!this.state.kampung_pramuka) {
      this.state.kampung_pramuka = [];
    }
    this.state.kampung_pramuka = this.state.kampung_pramuka.filter(kp => kp.id !== id);
    this.save();
  }

  // KTA Config
  public getKtaConfig(): KtaConfig {
    if (!this.state.kta_config) {
      this.state.kta_config = DEFAULT_KTA_CONFIG;
      this.save();
    }
    return this.state.kta_config;
  }

  public setKtaConfig(config: KtaConfig): void {
    this.state.kta_config = {
      nama_ketua: config.nama_ketua || DEFAULT_KTA_CONFIG.nama_ketua,
      tanda_tangan_url: config.tanda_tangan_url || '',
      stempel_url: config.stempel_url || ''
    };
    this.save();
  }
}
