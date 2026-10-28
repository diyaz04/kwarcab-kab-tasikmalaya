import type { Anggota, KwartirRanting, GugusDepan, User } from '../types';
import {
  buildTingkatanStats,
  countJk,
  countPelatih,
  countKpdKpl,
  countPeran,
  GOLONGAN_ORDER,
  GOLONGAN_LABEL,
  golonganLabel,
  normalizeJenisKelamin
} from './tingkatan';

export interface ExportRekapOptions {
  anggotaList: Anggota[];
  allKwarran: KwartirRanting[];
  gudepList: GugusDepan[];
  user: User;
  filterGolongan?: string; // 'all' or specific golongan
  ketuaNama?: string;
  sekretarisNama?: string;
  pusdatinNama?: string;
}

const getIndonesianDate = (d = new Date()) => {
  const months = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
  ];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
};

const getScopeLabel = (user: User, allKwarran: KwartirRanting[], gudepList: GugusDepan[]) => {
  if (user.role === 'gudep') {
    const gd = gudepList.find(g => g.id === user.ref_id);
    return `Gugus Depan ${gd?.nama_pangkalan || 'Pangkalan'}`;
  }
  if (user.role === 'kwarran') {
    const kw = allKwarran.find(k => k.id === user.ref_id);
    return `Kwartir Ranting ${kw?.nama_kecamatan || 'Kecamatan'}`;
  }
  return 'Kwartir Cabang Kabupaten Tasikmalaya (Semua Wilayah)';
};

// =========================================================================
// 1. EXCEL EXPORT (.XLSX) MENGGUNAKAN EXCELJS
// =========================================================================
export const exportRekapTingkatanExcel = async (opts: ExportRekapOptions): Promise<void> => {
  const {
    anggotaList,
    allKwarran,
    gudepList,
    user,
    filterGolongan = 'all'
  } = opts;

  // Filter anggota sesuai golongan yang dipilih (jika bukan 'all')
  const filteredAnggota = filterGolongan === 'all'
    ? anggotaList
    : anggotaList.filter(a => a.golongan === filterGolongan);

  if (filteredAnggota.length === 0) {
    throw new Error('Tidak ada data anggota untuk diekspor ke Excel.');
  }

  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kwarcab Pramuka Kab. Tasikmalaya';
  wb.created = new Date();

  const scope = getScopeLabel(user, allKwarran, gudepList);
  const todayStr = getIndonesianDate();
  const allJk = countJk(filteredAnggota);
  const totalAll = filteredAnggota.length;

  // -------------------------------------------------------------
  // SHEET 1: REKAP TINGKATAN
  // -------------------------------------------------------------
  const ws1 = wb.addWorksheet('Rekap Tingkatan', {
    views: [{ showGridLines: true }]
  });

  // Judul Dokumen
  ws1.mergeCells('A1:H1');
  const title1 = ws1.getCell('A1');
  title1.value = 'GERAKAN PRAMUKA KWARTIR CABANG KABUPATEN TASIKMALAYA';
  title1.font = { name: 'Arial', size: 13, bold: true, color: { argb: 'FF15803D' } };
  title1.alignment = { horizontal: 'center', vertical: 'middle' };

  ws1.mergeCells('A2:H2');
  const title2 = ws1.getCell('A2');
  title2.value = 'LAPORAN REKAPITULASI ANGGOTA BERDASARKAN GOLONGAN & TINGKATAN';
  title2.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FF111827' } };
  title2.alignment = { horizontal: 'center', vertical: 'middle' };

  ws1.mergeCells('A3:H3');
  const title3 = ws1.getCell('A3');
  title3.value = `Wilayah: ${scope}   |   Saringan: ${filterGolongan === 'all' ? 'Semua Golongan' : golonganLabel(filterGolongan)}   |   Tanggal Unduh: ${todayStr}`;
  title3.font = { name: 'Arial', size: 9, italic: true, color: { argb: 'FF4B5563' } };
  title3.alignment = { horizontal: 'center', vertical: 'middle' };

  ws1.mergeCells('A4:H4');
  const title4 = ws1.getCell('A4');
  title4.value = `Ringkasan: Total ${totalAll} Anggota  (Laki-laki: ${allJk.l} • Perempuan: ${allJk.p}${allJk.u > 0 ? ` • Belum Diisi: ${allJk.u}` : ''})`;
  title4.font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FF065F46' } };
  title4.alignment = { horizontal: 'center', vertical: 'middle' };

  // Set lebar kolom sheet 1
  ws1.columns = [
    { key: 'no', width: 6 },
    { key: 'golongan', width: 20 },
    { key: 'tingkatan', width: 34 },
    { key: 'l', width: 14 },
    { key: 'p', width: 14 },
    { key: 'total', width: 15 },
    { key: 'pct_gol', width: 16 },
    { key: 'pct_tot', width: 16 }
  ];

  // Header Tabel
  const headerRowIdx = 6;
  const headerRow = ws1.getRow(headerRowIdx);
  headerRow.height = 26;
  headerRow.values = [
    'No',
    'Golongan',
    'Tingkatan / Jenjang',
    'Laki-laki (L)',
    'Perempuan (P)',
    'Total Anggota',
    '% dari Golongan',
    '% dari Grand Total'
  ];

  const headerFill: any = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15803D' } };
  const borderThin: any = {
    top: { style: 'thin', color: { argb: 'FF9CA3AF' } },
    left: { style: 'thin', color: { argb: 'FF9CA3AF' } },
    bottom: { style: 'thin', color: { argb: 'FF9CA3AF' } },
    right: { style: 'thin', color: { argb: 'FF9CA3AF' } }
  };

  headerRow.eachCell(cell => {
    cell.fill = headerFill;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = borderThin;
  });

  // Isi Data Statistik
  const stats = buildTingkatanStats(filteredAnggota);
  const activeStats = filterGolongan === 'all'
    ? stats
    : stats.filter(s => s.golongan === filterGolongan);

  let curRow = headerRowIdx + 1;
  let counter = 1;

  activeStats.forEach(gStat => {
    const gLabel = GOLONGAN_LABEL[gStat.golongan] || gStat.golongan;

    if (gStat.golongan === 'calon_siaga') {
      const pctTot = totalAll > 0 ? (gStat.total / totalAll) * 100 : 0;
      const r = ws1.getRow(curRow++);
      r.height = 20;
      r.values = [
        counter++,
        gLabel,
        'Calon Siaga (Belum Dilantik)',
        gStat.l,
        gStat.p,
        gStat.total,
        '100.0%',
        `${pctTot.toFixed(1)}%`
      ];
      r.eachCell((c, col) => {
        c.font = { name: 'Arial', size: 9 };
        c.border = borderThin;
        if (col === 1) c.alignment = { horizontal: 'center', vertical: 'middle' };
        else if (col >= 4 && col <= 6) c.alignment = { horizontal: 'right', vertical: 'middle' };
        else if (col >= 7) c.alignment = { horizontal: 'center', vertical: 'middle' };
        else c.alignment = { vertical: 'middle' };
      });
      return;
    }

    // Baris per tingkatan
    gStat.rows.forEach(tRow => {
      const pctGol = gStat.total > 0 ? (tRow.count / gStat.total) * 100 : 0;
      const pctTot = totalAll > 0 ? (tRow.count / totalAll) * 100 : 0;
      const r = ws1.getRow(curRow++);
      r.height = 20;
      r.values = [
        counter++,
        gLabel,
        tRow.name,
        tRow.l,
        tRow.p,
        tRow.count,
        `${pctGol.toFixed(1)}%`,
        `${pctTot.toFixed(1)}%`
      ];
      r.eachCell((c, col) => {
        c.font = { name: 'Arial', size: 9 };
        c.border = borderThin;
        if (col === 1) c.alignment = { horizontal: 'center', vertical: 'middle' };
        else if (col >= 4 && col <= 6) c.alignment = { horizontal: 'right', vertical: 'middle' };
        else if (col >= 7) c.alignment = { horizontal: 'center', vertical: 'middle' };
        else c.alignment = { vertical: 'middle' };
      });
    });

    // Jika ada yang belum sesuai
    if (gStat.lainnya > 0) {
      const r = ws1.getRow(curRow++);
      r.height = 20;
      r.values = [
        counter++,
        gLabel,
        'Tingkatan Lainnya / Belum Sesuai',
        0,
        0,
        gStat.lainnya,
        '-',
        '-'
      ];
      r.eachCell((c, col) => {
        c.font = { name: 'Arial', size: 9, italic: true };
        c.border = borderThin;
        if (col === 1) c.alignment = { horizontal: 'center', vertical: 'middle' };
        else if (col >= 4 && col <= 6) c.alignment = { horizontal: 'right', vertical: 'middle' };
        else c.alignment = { vertical: 'middle' };
      });
    }

    // Subtotal Row
    const subRow = ws1.getRow(curRow++);
    subRow.height = 22;
    const pctSubTot = totalAll > 0 ? (gStat.total / totalAll) * 100 : 0;
    subRow.values = [
      '',
      `SUBTOTAL ${gLabel.toUpperCase()}`,
      `Total Golongan ${gLabel}`,
      gStat.l,
      gStat.p,
      gStat.total,
      '100.0%',
      `${pctSubTot.toFixed(1)}%`
    ];

    const subFillColor = gStat.golongan === 'siaga' ? 'FFDCFCE7'
      : gStat.golongan === 'penggalang' ? 'FFFEE2E2'
      : gStat.golongan === 'penegak' ? 'FFFEF9C3'
      : gStat.golongan === 'pandega' ? 'FFFEF3C7'
      : gStat.golongan === 'dewasa' ? 'FFF3E8FF'
      : 'FFF3F4F6';

    subRow.eachCell((c, col) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: subFillColor } };
      c.font = { name: 'Arial', size: 9, bold: true };
      c.border = {
        top: { style: 'thin', color: { argb: 'FF4B5563' } },
        bottom: { style: 'thin', color: { argb: 'FF4B5563' } },
        left: { style: 'thin', color: { argb: 'FF9CA3AF' } },
        right: { style: 'thin', color: { argb: 'FF9CA3AF' } }
      };
      if (col >= 4 && col <= 6) c.alignment = { horizontal: 'right', vertical: 'middle' };
      else if (col >= 7) c.alignment = { horizontal: 'center', vertical: 'middle' };
      else c.alignment = { vertical: 'middle' };
    });
  });

  // GRAND TOTAL ROW
  const grandRow = ws1.getRow(curRow++);
  grandRow.height = 24;
  grandRow.values = [
    '',
    'GRAND TOTAL',
    'TOTAL KESELURUHAN ANGGOTA',
    allJk.l,
    allJk.p,
    allJk.total,
    '-',
    '100.0%'
  ];
  grandRow.eachCell((c, col) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    c.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF0F172A' } };
    c.border = {
      top: { style: 'medium', color: { argb: 'FF1E293B' } },
      bottom: { style: 'double', color: { argb: 'FF1E293B' } },
      left: { style: 'thin', color: { argb: 'FF9CA3AF' } },
      right: { style: 'thin', color: { argb: 'FF9CA3AF' } }
    };
    if (col >= 4 && col <= 6) c.alignment = { horizontal: 'right', vertical: 'middle' };
    else if (col >= 7) c.alignment = { horizontal: 'center', vertical: 'middle' };
    else c.alignment = { vertical: 'middle' };
  });

  // Tabel Rincian Dewasa (Pelatih & Peran) di bawah
  curRow += 2;
  ws1.mergeCells(`A${curRow}:F${curRow}`);
  const secTitle = ws1.getCell(`A${curRow}`);
  secTitle.value = 'RINCIAN KHUSUS ANGGOTA DEWASA (PELATIH & PERAN PEMBINA)';
  secTitle.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF6B21A8' } };
  secTitle.alignment = { vertical: 'middle' };
  curRow++;

  const subHeader = ws1.getRow(curRow++);
  subHeader.height = 22;
  subHeader.values = ['No', 'Kategori / Peran', 'Keterangan', 'Laki-laki (L)', 'Perempuan (P)', 'Total'];
  subHeader.eachCell(c => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF7E22CE' } };
    c.font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = borderThin;
  });

  // Pelatih
  const pelatihMember = filteredAnggota.filter(a => a.is_pelatih === true && (a.tingkatan?.includes('KPD') || a.tingkatan?.includes('KPL')));
  const pelatihJk = countJk(pelatihMember);
  const kpdKplCount = countKpdKpl(filteredAnggota);
  const peranData = countPeran(filteredAnggota);

  const addDewasaRow = (no: number, kat: string, ket: string, l: number, p: number, tot: number) => {
    const r = ws1.getRow(curRow++);
    r.height = 20;
    r.values = [no, kat, ket, l, p, tot];
    r.eachCell((c, col) => {
      c.font = { name: 'Arial', size: 9 };
      c.border = borderThin;
      if (col === 1) c.alignment = { horizontal: 'center', vertical: 'middle' };
      else if (col >= 4) c.alignment = { horizontal: 'right', vertical: 'middle' };
      else c.alignment = { vertical: 'middle' };
    });
  };

  addDewasaRow(1, 'Pelatih Pembina Terverifikasi', 'Anggota KPD/KPL berstatus Pelatih Aktif', pelatihJk.l, pelatihJk.p, pelatihMember.length);
  addDewasaRow(2, 'Lulusan Kursus Pelatih (KPD/KPL)', 'Total anggota berkualifikasi KPD & KPL', 0, 0, kpdKplCount);

  let peranNo = 3;
  peranData.rows.forEach(pRow => {
    addDewasaRow(peranNo++, `Peran: ${pRow.label}`, 'Penugasan aktif pembina di gugus/satuan', pRow.l, pRow.p, pRow.count);
  });

  // -------------------------------------------------------------
  // SHEET 2: REKAP PER WILAYAH (KWARRAN / GUDEP)
  // -------------------------------------------------------------
  if (user.role === 'kwarcab' || user.role === 'staff_kwarcab') {
    const ws2 = wb.addWorksheet('Rekap Per Kwarran', { views: [{ showGridLines: true }] });
    ws2.mergeCells('A1:L1');
    const tW1 = ws2.getCell('A1');
    tW1.value = 'REKAPITULASI JUMLAH ANGGOTA PRAMUKA PER KWARTIR RANTING';
    tW1.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FF15803D' } };
    tW1.alignment = { horizontal: 'center', vertical: 'middle' };

    ws2.columns = [
      { width: 6 },  // No
      { width: 22 }, // Kwarran
      { width: 12 }, // Status
      { width: 12 }, // Calon Siaga
      { width: 12 }, // Siaga
      { width: 13 }, // Penggalang
      { width: 12 }, // Penegak
      { width: 12 }, // Pandega
      { width: 12 }, // Dewasa
      { width: 12 }, // Pelatih
      { width: 12 }, // L
      { width: 12 }, // P
      { width: 14 }  // Total
    ];

    const wHeader = ws2.getRow(3);
    wHeader.height = 24;
    wHeader.values = [
      'No',
      'Kwartir Ranting',
      'Status',
      'C. Siaga',
      'Siaga',
      'Penggalang',
      'Penegak',
      'Pandega',
      'Dewasa',
      'Pelatih',
      'Laki-laki',
      'Perempuan',
      'Total Anggota'
    ];
    wHeader.eachCell(c => {
      c.fill = headerFill;
      c.font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      c.border = borderThin;
    });

    let wRowIdx = 4;
    let wNo = 1;
    const sortedKwarran = [...allKwarran].sort((a, b) => a.nama_kecamatan.localeCompare(b.nama_kecamatan));

    let sumCS = 0, sumS = 0, sumG = 0, sumT = 0, sumD = 0, sumDw = 0, sumPel = 0, sumL = 0, sumP = 0, sumTot = 0;

    sortedKwarran.forEach(kw => {
      const kwMembers = filteredAnggota.filter(a => a.kwartir_ranting_id === kw.id);
      const cs = kwMembers.filter(a => a.golongan === 'calon_siaga').length;
      const s = kwMembers.filter(a => a.golongan === 'siaga').length;
      const g = kwMembers.filter(a => a.golongan === 'penggalang').length;
      const t = kwMembers.filter(a => a.golongan === 'penegak').length;
      const d = kwMembers.filter(a => a.golongan === 'pandega').length;
      const dw = kwMembers.filter(a => a.golongan === 'dewasa').length;
      const pel = countPelatih(kwMembers);
      const jk = countJk(kwMembers);
      const tot = kwMembers.length;

      sumCS += cs; sumS += s; sumG += g; sumT += t; sumD += d; sumDw += dw;
      sumPel += pel; sumL += jk.l; sumP += jk.p; sumTot += tot;

      const r = ws2.getRow(wRowIdx++);
      r.height = 19;
      r.values = [wNo++, kw.nama_kecamatan, kw.status?.toUpperCase() || 'AKTIF', cs, s, g, t, d, dw, pel, jk.l, jk.p, tot];
      r.eachCell((c, col) => {
        c.font = { name: 'Arial', size: 9 };
        c.border = borderThin;
        if (col === 1 || col === 3) c.alignment = { horizontal: 'center', vertical: 'middle' };
        else if (col >= 4) c.alignment = { horizontal: 'right', vertical: 'middle' };
        else c.alignment = { vertical: 'middle' };
      });
    });

    // Baris Total Sheet 2
    const totalWRow = ws2.getRow(wRowIdx++);
    totalWRow.height = 22;
    totalWRow.values = ['', 'TOTAL KWARCAB', '', sumCS, sumS, sumG, sumT, sumD, sumDw, sumPel, sumL, sumP, sumTot];
    totalWRow.eachCell((c, col) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
      c.font = { name: 'Arial', size: 9, bold: true };
      c.border = {
        top: { style: 'medium', color: { argb: 'FF1E293B' } },
        bottom: { style: 'double', color: { argb: 'FF1E293B' } }
      };
      if (col >= 4) c.alignment = { horizontal: 'right', vertical: 'middle' };
      else c.alignment = { vertical: 'middle' };
    });
  } else if (user.role === 'kwarran') {
    // Sheet 2 untuk Kwarran: Rekap per Gugus Depan
    const ws2 = wb.addWorksheet('Rekap Per Gudep', { views: [{ showGridLines: true }] });
    ws2.mergeCells('A1:L1');
    const tW1 = ws2.getCell('A1');
    tW1.value = `REKAPITULASI ANGGOTA PER GUGUS DEPAN - ${scope.toUpperCase()}`;
    tW1.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FF15803D' } };
    tW1.alignment = { horizontal: 'center', vertical: 'middle' };

    ws2.columns = [
      { width: 6 },  // No
      { width: 28 }, // Nama Pangkalan
      { width: 16 }, // No Gudep
      { width: 11 }, // Calon Siaga
      { width: 11 }, // Siaga
      { width: 12 }, // Penggalang
      { width: 11 }, // Penegak
      { width: 11 }, // Pandega
      { width: 11 }, // Dewasa
      { width: 11 }, // Pelatih
      { width: 11 }, // L
      { width: 11 }, // P
      { width: 13 }  // Total
    ];

    const wHeader = ws2.getRow(3);
    wHeader.height = 24;
    wHeader.values = [
      'No',
      'Nama Pangkalan (Gudep)',
      'No. Gudep Pa/Pi',
      'C. Siaga',
      'Siaga',
      'Penggalang',
      'Penegak',
      'Pandega',
      'Dewasa',
      'Pelatih',
      'Laki-laki',
      'Perempuan',
      'Total Anggota'
    ];
    wHeader.eachCell(c => {
      c.fill = headerFill;
      c.font = { name: 'Arial', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      c.border = borderThin;
    });

    let wRowIdx = 4;
    let wNo = 1;
    gudepList.forEach(gd => {
      const gdMembers = filteredAnggota.filter(a => a.gudep_id === gd.id);
      const cs = gdMembers.filter(a => a.golongan === 'calon_siaga').length;
      const s = gdMembers.filter(a => a.golongan === 'siaga').length;
      const g = gdMembers.filter(a => a.golongan === 'penggalang').length;
      const t = gdMembers.filter(a => a.golongan === 'penegak').length;
      const d = gdMembers.filter(a => a.golongan === 'pandega').length;
      const dw = gdMembers.filter(a => a.golongan === 'dewasa').length;
      const pel = countPelatih(gdMembers);
      const jk = countJk(gdMembers);
      const tot = gdMembers.length;

      const noGd = [(gd as any).no_gudep_putra, (gd as any).no_gudep_putri, (gd as any).nomor_gudep].filter(Boolean).join(' / ') || '-';

      const r = ws2.getRow(wRowIdx++);
      r.height = 19;
      r.values = [wNo++, gd.nama_pangkalan, noGd, cs, s, g, t, d, dw, pel, jk.l, jk.p, tot];
      r.eachCell((c, col) => {
        c.font = { name: 'Arial', size: 9 };
        c.border = borderThin;
        if (col === 1 || col === 3) c.alignment = { horizontal: 'center', vertical: 'middle' };
        else if (col >= 4) c.alignment = { horizontal: 'right', vertical: 'middle' };
        else c.alignment = { vertical: 'middle' };
      });
    });
  }

  // Generate File Excel & Unduh
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const filterTag = filterGolongan === 'all' ? 'SEMUA_GOLONGAN' : filterGolongan.toUpperCase();
  a.download = `REKAP_ANGGOTA_TINGKATAN_${filterTag}_${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

// =========================================================================
// 2. PDF EXPORT (CETAK DOKUMEN RESMI A4 / SAVE TO PDF)
// =========================================================================
export const exportRekapTingkatanPDF = (opts: ExportRekapOptions): void => {
  const {
    anggotaList,
    allKwarran,
    gudepList,
    user,
    filterGolongan = 'all',
    ketuaNama = 'H. Cecep Nurul Yakin, S.Pd., M.A.P.',
    sekretarisNama = 'Asep Supriadi, S.Sos.'
  } = opts;

  const filteredAnggota = filterGolongan === 'all'
    ? anggotaList
    : anggotaList.filter(a => a.golongan === filterGolongan);

  if (filteredAnggota.length === 0) {
    throw new Error('Tidak ada data anggota untuk dicetak ke PDF.');
  }

  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    throw new Error('Jendela pop-up terblokir oleh browser. Harap izinkan pop-up untuk mencetak dokumen.');
  }

  const scope = getScopeLabel(user, allKwarran, gudepList);
  const todayStr = getIndonesianDate();
  const allJk = countJk(filteredAnggota);
  const totalAll = filteredAnggota.length;
  const stats = buildTingkatanStats(filteredAnggota);
  const activeStats = filterGolongan === 'all'
    ? stats
    : stats.filter(s => s.golongan === filterGolongan);

  const pelatihMember = filteredAnggota.filter(a => a.is_pelatih === true && (a.tingkatan?.includes('KPD') || a.tingkatan?.includes('KPL')));
  const pelatihJk = countJk(pelatihMember);
  const peranData = countPeran(filteredAnggota);

  // Buat baris tabel tingkatan
  let tableRowsHtml = '';
  let counter = 1;

  activeStats.forEach(gStat => {
    const gLabel = GOLONGAN_LABEL[gStat.golongan] || gStat.golongan;

    if (gStat.golongan === 'calon_siaga') {
      const pctTot = totalAll > 0 ? ((gStat.total / totalAll) * 100).toFixed(1) : '0.0';
      tableRowsHtml += `
        <tr>
          <td style="text-align: center;">${counter++}</td>
          <td><strong>${gLabel}</strong></td>
          <td>Calon Siaga (Belum Dilantik)</td>
          <td style="text-align: right;">${gStat.l}</td>
          <td style="text-align: right;">${gStat.p}</td>
          <td style="text-align: right; font-weight: bold;">${gStat.total}</td>
          <td style="text-align: center;">100.0%</td>
          <td style="text-align: center;">${pctTot}%</td>
        </tr>
      `;
      return;
    }

    gStat.rows.forEach(tRow => {
      const pctGol = gStat.total > 0 ? ((tRow.count / gStat.total) * 100).toFixed(1) : '0.0';
      const pctTot = totalAll > 0 ? ((tRow.count / totalAll) * 100).toFixed(1) : '0.0';
      tableRowsHtml += `
        <tr>
          <td style="text-align: center;">${counter++}</td>
          <td>${gLabel}</td>
          <td>${tRow.name}</td>
          <td style="text-align: right;">${tRow.l}</td>
          <td style="text-align: right;">${tRow.p}</td>
          <td style="text-align: right; font-weight: bold;">${tRow.count}</td>
          <td style="text-align: center;">${pctGol}%</td>
          <td style="text-align: center;">${pctTot}%</td>
        </tr>
      `;
    });

    if (gStat.lainnya > 0) {
      tableRowsHtml += `
        <tr style="color: #666; font-style: italic;">
          <td style="text-align: center;">${counter++}</td>
          <td>${gLabel}</td>
          <td>Tingkatan Lainnya / Belum Sesuai</td>
          <td style="text-align: right;">-</td>
          <td style="text-align: right;">-</td>
          <td style="text-align: right; font-weight: bold;">${gStat.lainnya}</td>
          <td style="text-align: center;">-</td>
          <td style="text-align: center;">-</td>
        </tr>
      `;
    }

    // Subtotal Row
    const pctSubTot = totalAll > 0 ? ((gStat.total / totalAll) * 100).toFixed(1) : '0.0';
    const subBg = gStat.golongan === 'siaga' ? '#dcfce7'
      : gStat.golongan === 'penggalang' ? '#fee2e2'
      : gStat.golongan === 'penegak' ? '#fef9c3'
      : gStat.golongan === 'pandega' ? '#fef3c7'
      : gStat.golongan === 'dewasa' ? '#f3e8ff'
      : '#f1f5f9';

    tableRowsHtml += `
      <tr style="background-color: ${subBg}; font-weight: bold; border-top: 1.5px solid #666; border-bottom: 1.5px solid #666;">
        <td></td>
        <td colspan="2" style="text-transform: uppercase;">SUBTOTAL GOLONGAN ${gLabel}</td>
        <td style="text-align: right;">${gStat.l}</td>
        <td style="text-align: right;">${gStat.p}</td>
        <td style="text-align: right;">${gStat.total}</td>
        <td style="text-align: center;">100.0%</td>
        <td style="text-align: center;">${pctSubTot}%</td>
      </tr>
    `;
  });

  // Grand Total Row
  tableRowsHtml += `
    <tr style="background-color: #e2e8f0; font-weight: 900; font-size: 11.5px; border-top: 2px solid #000; border-bottom: 4px double #000;">
      <td></td>
      <td colspan="2" style="letter-spacing: 0.5px;">GRAND TOTAL KESELURUHAN ANGGOTA</td>
      <td style="text-align: right;">${allJk.l}</td>
      <td style="text-align: right;">${allJk.p}</td>
      <td style="text-align: right;">${allJk.total}</td>
      <td style="text-align: center;">-</td>
      <td style="text-align: center;">100.0%</td>
    </tr>
  `;

  // Baris Rincian Dewasa
  let dewasaRowsHtml = `
    <tr>
      <td style="text-align: center;">1</td>
      <td><strong>Pelatih Pembina Terverifikasi</strong></td>
      <td>Anggota KPD/KPL dengan status Pelatih Aktif</td>
      <td style="text-align: right;">${pelatihJk.l}</td>
      <td style="text-align: right;">${pelatihJk.p}</td>
      <td style="text-align: right; font-weight: bold;">${pelatihMember.length}</td>
    </tr>
  `;

  peranData.rows.forEach((pRow, idx) => {
    dewasaRowsHtml += `
      <tr>
        <td style="text-align: center;">${idx + 2}</td>
        <td>Peran: ${pRow.label}</td>
        <td>Penugasan Pembina di Satuan / Pangkalan</td>
        <td style="text-align: right;">${pRow.l}</td>
        <td style="text-align: right;">${pRow.p}</td>
        <td style="text-align: right; font-weight: bold;">${pRow.count}</td>
      </tr>
    `;
  });

  const htmlContent = `
    <!DOCTYPE html>
    <html lang="id">
    <head>
      <meta charset="utf-8" />
      <title>Laporan Rekapitulasi Anggota Per Tingkatan - Kwarcab Tasikmalaya</title>
      <style>
        * { box-sizing: border-box; }
        body {
          font-family: 'Times New Roman', Times, serif;
          color: #000;
          background-color: #fff;
          margin: 0;
          padding: 24px;
          line-height: 1.35;
          font-size: 11px;
        }
        .no-print-bar {
          position: sticky;
          top: 0;
          z-index: 100;
          background: #0f172a;
          color: #fff;
          padding: 12px 20px;
          border-radius: 12px;
          margin-bottom: 24px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        }
        .no-print-bar button {
          cursor: pointer;
          font-weight: bold;
          font-size: 12px;
          padding: 8px 16px;
          border-radius: 8px;
          border: none;
          transition: all 0.2s;
        }
        .btn-print {
          background-color: #15803d;
          color: white;
          margin-right: 8px;
        }
        .btn-print:hover { background-color: #166534; }
        .btn-close {
          background-color: #334155;
          color: white;
        }
        .btn-close:hover { background-color: #475569; }

        .kop-container {
          display: flex;
          align-items: center;
          justify-content: space-between;
          border-bottom: 4px double #111;
          padding-bottom: 8px;
          margin-bottom: 16px;
        }
        .kop-logo-left { width: 70px; height: auto; }
        .kop-logo-right { width: 85px; height: auto; }
        .kop-center { text-align: center; flex: 1; padding: 0 16px; }
        .kop-center h2 {
          font-family: Arial, sans-serif;
          font-size: 15px;
          font-weight: bold;
          margin: 0;
          letter-spacing: 1.5px;
          color: #111;
        }
        .kop-center h1 {
          font-size: 24px;
          font-weight: 900;
          margin: 2px 0;
          letter-spacing: -0.5px;
          color: #000;
        }
        .kop-center p {
          font-size: 11px;
          font-style: italic;
          margin: 0;
          color: #333;
        }

        .title-block {
          text-align: center;
          margin-bottom: 16px;
        }
        .title-block h3 {
          font-family: Arial, sans-serif;
          font-size: 14px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          margin: 0 0 4px 0;
          text-decoration: underline;
        }
        .title-block p {
          margin: 2px 0;
          font-size: 11px;
          color: #333;
        }

        .badge-grid {
          display: flex;
          gap: 12px;
          margin-bottom: 16px;
        }
        .badge-card {
          flex: 1;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          padding: 8px 12px;
          background: #f8fafc;
          text-align: center;
        }
        .badge-card .num {
          font-family: Arial, sans-serif;
          font-size: 18px;
          font-weight: 900;
          color: #15803d;
        }
        .badge-card .lbl {
          font-size: 9px;
          font-weight: bold;
          text-transform: uppercase;
          color: #475569;
        }

        table {
          width: 100%;
          border-collapse: collapse;
          margin-bottom: 20px;
          font-size: 10.5px;
        }
        th, td {
          border: 1px solid #333;
          padding: 5px 7px;
        }
        th {
          background-color: #f1f5f9;
          font-weight: bold;
          text-align: center;
          text-transform: uppercase;
          font-size: 9.5px;
        }

        .section-header {
          font-family: Arial, sans-serif;
          font-size: 11px;
          font-weight: bold;
          text-transform: uppercase;
          color: #1e293b;
          margin: 16px 0 6px 0;
          letter-spacing: 0.5px;
          display: flex;
          align-items: center;
          gap: 8px;
        }

        .signature-section {
          margin-top: 30px;
          display: flex;
          justify-content: space-between;
          page-break-inside: avoid;
        }
        .signature-box {
          width: 250px;
          text-align: center;
          font-size: 11px;
        }
        .signature-space { height: 70px; }
        .signature-name {
          font-weight: bold;
          text-decoration: underline;
        }

        @media print {
          @page {
            size: A4 portrait;
            margin: 12mm 15mm 15mm 15mm;
          }
          body { padding: 0; }
          .no-print-bar { display: none !important; }
        }
      </style>
    </head>
    <body>
      <div class="no-print-bar">
        <div>
          <strong style="font-size: 13px;">Pratinjau Dokumen Rekap Anggota</strong>
          <span style="font-size: 11px; opacity: 0.8; margin-left: 10px;">Gunakan opsi 'Save as PDF' di printer browser untuk menyimpan file PDF.</span>
        </div>
        <div>
          <button class="btn-print" onclick="window.print()">Cetak / Simpan PDF</button>
          <button class="btn-close" onclick="window.close()">Tutup</button>
        </div>
      </div>

      <!-- KOP SURAT RESMI -->
      <div class="kop-container">
        <div style="width: 80px; text-align: left;">
          <img src="/tunas.png" class="kop-logo-left" alt="Tunas Kelapa" />
        </div>
        <div class="kop-center">
          <h2>GERAKAN PRAMUKA</h2>
          <h1>KWARTIR CABANG KAB. TASIKMALAYA</h1>
          <p>Sekretariat: Jln. Dalem Wirawangsa KM 1 Tasikmalaya 46462 • Jawa Barat</p>
        </div>
        <div style="width: 85px; text-align: right;">
          <img src="/wosm.png" class="kop-logo-right" alt="WOSM" />
        </div>
      </div>

      <!-- JUDUL LAPORAN -->
      <div class="title-block">
        <h3>REKAPITULASI DATA ANGGOTA PRAMUKA PER GOLONGAN &amp; TINGKATAN</h3>
        <p><strong>Wilayah:</strong> ${scope} &nbsp;|&nbsp; <strong>Saringan:</strong> ${filterGolongan === 'all' ? 'Semua Golongan' : golonganLabel(filterGolongan)}</p>
        <p>Tanggal Cetak: ${todayStr}</p>
      </div>

      <!-- HIGHLIGHT KARTU STATISTIK -->
      <div class="badge-grid">
        <div class="badge-card">
          <div class="num">${totalAll}</div>
          <div class="lbl">Total Anggota</div>
        </div>
        <div class="badge-card">
          <div class="num" style="color: #2563eb;">${allJk.l}</div>
          <div class="lbl">Laki-laki</div>
        </div>
        <div class="badge-card">
          <div class="num" style="color: #db2777;">${allJk.p}</div>
          <div class="lbl">Perempuan</div>
        </div>
        <div class="badge-card">
          <div class="num" style="color: #7c3aed;">${pelatihMember.length}</div>
          <div class="lbl">Pelatih Terverifikasi</div>
        </div>
      </div>

      <!-- TABEL UTAMA REKAP TINGKATAN -->
      <div class="section-header">1. Rincian Anggota Menurut Golongan dan Tingkatan</div>
      <table>
        <thead>
          <tr>
            <th style="width: 5%;">No</th>
            <th style="width: 18%;">Golongan</th>
            <th style="width: 33%;">Tingkatan / Jenjang</th>
            <th style="width: 11%;">L</th>
            <th style="width: 11%;">P</th>
            <th style="width: 12%;">Total</th>
            <th style="width: 10%;">% Gol</th>
            <th style="width: 10%;">% Tot</th>
          </tr>
        </thead>
        <tbody>
          ${tableRowsHtml}
        </tbody>
      </table>

      <!-- TABEL RINCIAN DEWASA (PELATIH & PERAN) -->
      <div class="section-header">2. Rincian Anggota Dewasa (Kualifikasi Pelatih &amp; Peran Pembina)</div>
      <table>
        <thead>
          <tr>
            <th style="width: 5%;">No</th>
            <th style="width: 32%;">Kategori / Kualifikasi</th>
            <th style="width: 39%;">Keterangan</th>
            <th style="width: 8%;">L</th>
            <th style="width: 8%;">P</th>
            <th style="width: 8%;">Total</th>
          </tr>
        </thead>
        <tbody>
          ${dewasaRowsHtml}
        </tbody>
      </table>

      <!-- PENGESAHAN TANDA TANGAN -->
      <div class="signature-section">
        <div class="signature-box">
          <p>Mengetahui,</p>
          <p style="font-weight: bold;">
            ${user.role === 'kwarran' ? 'Ketua Kwartir Ranting' : 'Ketua Kwartir Cabang'}
          </p>
          <div class="signature-space"></div>
          <p class="signature-name">${user.role === 'kwarran' ? 'Ketua Kwarran' : ketuaNama}</p>
          <p>${user.role === 'kwarran' ? 'Kwartir Ranting' : 'Kwartir Cabang Kab. Tasikmalaya'}</p>
        </div>

        <div class="signature-box">
          <p>Tasikmalaya, ${todayStr}</p>
          <p style="font-weight: bold;">
            ${user.role === 'kwarran' ? 'Sekretaris Kwarran' : 'Sekretaris Kwartir Cabang'}
          </p>
          <div class="signature-space"></div>
          <p class="signature-name">${user.role === 'kwarran' ? 'Sekretaris Kwarran' : sekretarisNama}</p>
          <p>${user.role === 'kwarran' ? 'Kwartir Ranting' : 'Sekretariat Kwarcab'}</p>
        </div>
      </div>

      <script>
        window.onload = function() {
          setTimeout(function() {
            window.print();
          }, 350);
        };
      </script>
    </body>
    </html>
  `;

  printWindow.document.write(htmlContent);
  printWindow.document.close();
};
