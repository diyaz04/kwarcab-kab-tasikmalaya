import type { Anggota, KwartirRanting, GugusDepan, User } from '../types';
import { countJk, countPelatih } from './tingkatan';

export interface ExportRekapKwarranOptions {
  allKwarran: KwartirRanting[];
  anggotaList: Anggota[];
  gudepList: GugusDepan[];
  user: User;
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

const STATUS_LABEL: Record<string, string> = {
  aktif: 'Aktif',
  transisi: 'Masa Transisi',
  'non-aktif': 'Non-Aktif'
};

// =========================================================================
// 1. EKSPOR REKAP SEMUA KWARRAN KE EXCEL (.XLSX)
// =========================================================================
export const exportRekapSemuaKwarranExcel = async (opts: ExportRekapKwarranOptions): Promise<void> => {
  const {
    allKwarran,
    anggotaList,
    gudepList,
    ketuaNama = 'H. Cecep Nurul Yakin, S.Pd., M.A.P.',
    sekretarisNama = 'Asep Supriadi, S.Sos.'
  } = opts;

  if (allKwarran.length === 0) {
    throw new Error('Tidak ada data Kwartir Ranting untuk diekspor.');
  }

  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Kwarcab Pramuka Kab. Tasikmalaya';
  wb.created = new Date();

  const todayStr = getIndonesianDate();
  const sortedKwarran = [...allKwarran].sort((a, b) => a.nama_kecamatan.localeCompare(b.nama_kecamatan));

  // -------------------------------------------------------------
  // SHEET 1: REKAPITULASI ANGGOTA PER KWARRAN
  // -------------------------------------------------------------
  const ws1 = wb.addWorksheet('Rekapitulasi Kwarran', { views: [{ showGridLines: true }] });

  // Judul Dokumen
  ws1.mergeCells('A1:P1');
  const title1 = ws1.getCell('A1');
  title1.value = 'GERAKAN PRAMUKA KWARTIR CABANG KABUPATEN TASIKMALAYA';
  title1.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FF15803D' } };
  title1.alignment = { horizontal: 'center', vertical: 'middle' };

  ws1.mergeCells('A2:P2');
  const title2 = ws1.getCell('A2');
  title2.value = 'REKAPITULASI DATA KWARTIR RANTING & DISTRIBUSI KEANGGOTAAN SE-KABUPATEN TASIKMALAYA';
  title2.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FF111827' } };
  title2.alignment = { horizontal: 'center', vertical: 'middle' };

  ws1.mergeCells('A3:P3');
  const title3 = ws1.getCell('A3');
  title3.value = `Tanggal Unduh: ${todayStr}   |   Total: ${allKwarran.length} Kwartir Ranting   |   Total Gudep: ${gudepList.length} Pangkalan   |   Total Anggota: ${anggotaList.length} Orang`;
  title3.font = { name: 'Arial', size: 9, italic: true, color: { argb: 'FF4B5563' } };
  title3.alignment = { horizontal: 'center', vertical: 'middle' };

  // Lebar Kolom Sheet 1
  ws1.columns = [
    { key: 'no', width: 6 },
    { key: 'kwarran', width: 22 },
    { key: 'status', width: 14 },
    { key: 'masa_khidmat', width: 16 },
    { key: 'ketua', width: 26 },
    { key: 'gudep', width: 12 },
    { key: 'calon_siaga', width: 12 },
    { key: 'siaga', width: 12 },
    { key: 'penggalang', width: 13 },
    { key: 'penegak', width: 12 },
    { key: 'pandega', width: 12 },
    { key: 'dewasa', width: 14 },
    { key: 'pelatih', width: 13 },
    { key: 'l', width: 12 },
    { key: 'p', width: 12 },
    { key: 'total', width: 15 }
  ];

  const headerFill: any = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15803D' } };
  const borderThin: any = {
    top: { style: 'thin', color: { argb: 'FF9CA3AF' } },
    left: { style: 'thin', color: { argb: 'FF9CA3AF' } },
    bottom: { style: 'thin', color: { argb: 'FF9CA3AF' } },
    right: { style: 'thin', color: { argb: 'FF9CA3AF' } }
  };

  const headerRowIdx = 5;
  const headerRow = ws1.getRow(headerRowIdx);
  headerRow.height = 28;
  headerRow.values = [
    'No',
    'Kwartir Ranting',
    'Status',
    'Masa Khidmat',
    'Ketua Kwarran',
    'Jml Gudep',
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

  headerRow.eachCell(cell => {
    cell.fill = headerFill;
    cell.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = borderThin;
  });

  let curRow = headerRowIdx + 1;
  let sumGudep = 0, sumCS = 0, sumS = 0, sumG = 0, sumT = 0, sumD = 0, sumDw = 0, sumPel = 0, sumL = 0, sumP = 0, sumTot = 0;

  sortedKwarran.forEach((kw, index) => {
    const kwGudepCount = gudepList.filter(g => g.kwartir_ranting_id === kw.id).length;
    const kwMembers = anggotaList.filter(a => a.kwartir_ranting_id === kw.id);

    const cs = kwMembers.filter(a => a.golongan === 'calon_siaga').length;
    const s = kwMembers.filter(a => a.golongan === 'siaga').length;
    const g = kwMembers.filter(a => a.golongan === 'penggalang').length;
    const t = kwMembers.filter(a => a.golongan === 'penegak').length;
    const d = kwMembers.filter(a => a.golongan === 'pandega').length;
    const dw = kwMembers.filter(a => a.golongan === 'dewasa').length;
    const pel = countPelatih(kwMembers);
    const jk = countJk(kwMembers);
    const tot = kwMembers.length;

    sumGudep += kwGudepCount;
    sumCS += cs; sumS += s; sumG += g; sumT += t; sumD += d; sumDw += dw;
    sumPel += pel; sumL += jk.l; sumP += jk.p; sumTot += tot;

    const r = ws1.getRow(curRow++);
    r.height = 20;
    r.values = [
      index + 1,
      kw.nama_kecamatan,
      STATUS_LABEL[kw.status] || kw.status?.toUpperCase() || 'Aktif',
      kw.masa_khidmat || '-',
      kw.ketua && kw.ketua !== '-' ? kw.ketua : '-',
      kwGudepCount,
      cs, s, g, t, d, dw, pel,
      jk.l, jk.p, tot
    ];

    r.eachCell((c, col) => {
      c.font = { name: 'Arial', size: 9 };
      c.border = borderThin;
      if (col === 1 || col === 3 || col === 4) c.alignment = { horizontal: 'center', vertical: 'middle' };
      else if (col >= 6) c.alignment = { horizontal: 'right', vertical: 'middle' };
      else c.alignment = { vertical: 'middle' };
    });
  });

  // Baris Anggota Tanpa Kwarran (jika ada)
  const orphanMembers = anggotaList.filter(a => !a.kwartir_ranting_id || !allKwarran.some(k => k.id === a.kwartir_ranting_id));
  if (orphanMembers.length > 0) {
    const cs = orphanMembers.filter(a => a.golongan === 'calon_siaga').length;
    const s = orphanMembers.filter(a => a.golongan === 'siaga').length;
    const g = orphanMembers.filter(a => a.golongan === 'penggalang').length;
    const t = orphanMembers.filter(a => a.golongan === 'penegak').length;
    const d = orphanMembers.filter(a => a.golongan === 'pandega').length;
    const dw = orphanMembers.filter(a => a.golongan === 'dewasa').length;
    const pel = countPelatih(orphanMembers);
    const jk = countJk(orphanMembers);
    const tot = orphanMembers.length;

    sumCS += cs; sumS += s; sumG += g; sumT += t; sumD += d; sumDw += dw;
    sumPel += pel; sumL += jk.l; sumP += jk.p; sumTot += tot;

    const r = ws1.getRow(curRow++);
    r.height = 20;
    r.values = ['-', 'Belum Ditentukan Kwarran', '-', '-', '-', 0, cs, s, g, t, d, dw, pel, jk.l, jk.p, tot];
    r.eachCell((c, col) => {
      c.font = { name: 'Arial', size: 9, italic: true };
      c.border = borderThin;
      if (col === 1 || col === 3 || col === 4) c.alignment = { horizontal: 'center', vertical: 'middle' };
      else if (col >= 6) c.alignment = { horizontal: 'right', vertical: 'middle' };
      else c.alignment = { vertical: 'middle' };
    });
  }

  // Baris Total Grand Total
  const totalRow = ws1.getRow(curRow++);
  totalRow.height = 24;
  totalRow.values = [
    '',
    'TOTAL KESELURUHAN SE-KABUPATEN',
    '',
    '',
    '',
    sumGudep,
    sumCS, sumS, sumG, sumT, sumD, sumDw, sumPel,
    sumL, sumP, sumTot
  ];

  totalRow.eachCell((c, col) => {
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
    c.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: 'FF0F172A' } };
    c.border = {
      top: { style: 'medium', color: { argb: 'FF1E293B' } },
      bottom: { style: 'double', color: { argb: 'FF1E293B' } },
      left: { style: 'thin', color: { argb: 'FF9CA3AF' } },
      right: { style: 'thin', color: { argb: 'FF9CA3AF' } }
    };
    if (col >= 6) c.alignment = { horizontal: 'right', vertical: 'middle' };
    else c.alignment = { vertical: 'middle' };
  });

  // -------------------------------------------------------------
  // SHEET 2: DATA PENGURUS & KONTAK KWARRAN
  // -------------------------------------------------------------
  const ws2 = wb.addWorksheet('Pengurus Kwarran', { views: [{ showGridLines: true }] });
  ws2.mergeCells('A1:H1');
  const t2_1 = ws2.getCell('A1');
  t2_1.value = 'DATA PENGURUS KWARTIR RANTING SE-KABUPATEN TASIKMALAYA';
  t2_1.font = { name: 'Arial', size: 12, bold: true, color: { argb: 'FF15803D' } };
  t2_1.alignment = { horizontal: 'center', vertical: 'middle' };

  ws2.columns = [
    { key: 'no', width: 6 },
    { key: 'kwarran', width: 24 },
    { key: 'status', width: 14 },
    { key: 'masa_khidmat', width: 16 },
    { key: 'ketua', width: 28 },
    { key: 'sekretaris', width: 28 },
    { key: 'bendahara', width: 28 },
    { key: 'jml_gudep', width: 14 }
  ];

  const pHeader = ws2.getRow(3);
  pHeader.height = 24;
  pHeader.values = [
    'No',
    'Kwartir Ranting',
    'Status',
    'Masa Khidmat',
    'Ketua Kwarran',
    'Sekretaris',
    'Bendahara',
    'Jumlah Gudep'
  ];

  pHeader.eachCell(c => {
    c.fill = headerFill;
    c.font = { name: 'Arial', size: 9.5, bold: true, color: { argb: 'FFFFFFFF' } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
    c.border = borderThin;
  });

  let pRowIdx = 4;
  sortedKwarran.forEach((kw, idx) => {
    const gdCount = gudepList.filter(g => g.kwartir_ranting_id === kw.id).length;
    const r = ws2.getRow(pRowIdx++);
    r.height = 20;
    r.values = [
      idx + 1,
      kw.nama_kecamatan,
      STATUS_LABEL[kw.status] || kw.status?.toUpperCase() || 'Aktif',
      kw.masa_khidmat || '-',
      kw.ketua || '-',
      kw.sekretaris || '-',
      kw.bendahara || '-',
      gdCount
    ];
    r.eachCell((c, col) => {
      c.font = { name: 'Arial', size: 9 };
      c.border = borderThin;
      if (col === 1 || col === 3 || col === 4) c.alignment = { horizontal: 'center', vertical: 'middle' };
      else if (col === 8) c.alignment = { horizontal: 'right', vertical: 'middle' };
      else c.alignment = { vertical: 'middle' };
    });
  });

  // Tulis buffer dan unduh
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `REKAP_SEMUA_KWARRAN_KWARCAB_TASIKMALAYA_${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

// =========================================================================
// 2. EKSPOR REKAP SEMUA KWARRAN KE PDF RESMI (A4 LANDSCAPE)
// =========================================================================
export const exportRekapSemuaKwarranPDF = (opts: ExportRekapKwarranOptions): void => {
  const {
    allKwarran,
    anggotaList,
    gudepList,
    ketuaNama = 'H. Cecep Nurul Yakin, S.Pd., M.A.P.',
    sekretarisNama = 'Asep Supriadi, S.Sos.'
  } = opts;

  if (allKwarran.length === 0) {
    throw new Error('Tidak ada data Kwartir Ranting untuk dicetak.');
  }

  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    throw new Error('Jendela pop-up terblokir oleh browser. Harap izinkan pop-up untuk mencetak dokumen.');
  }

  const todayStr = getIndonesianDate();
  const sortedKwarran = [...allKwarran].sort((a, b) => a.nama_kecamatan.localeCompare(b.nama_kecamatan));

  const totalAnggotaAll = anggotaList.length;
  const allJk = countJk(anggotaList);
  const totalPelatih = countPelatih(anggotaList);

  let sumGudep = 0, sumCS = 0, sumS = 0, sumG = 0, sumT = 0, sumD = 0, sumDw = 0, sumPel = 0, sumL = 0, sumP = 0, sumTot = 0;

  let tableRowsHtml = '';
  sortedKwarran.forEach((kw, index) => {
    const kwGudeps = gudepList.filter(g => g.kwartir_ranting_id === kw.id);
    const kwMembers = anggotaList.filter(a => a.kwartir_ranting_id === kw.id);

    const cs = kwMembers.filter(a => a.golongan === 'calon_siaga').length;
    const s = kwMembers.filter(a => a.golongan === 'siaga').length;
    const g = kwMembers.filter(a => a.golongan === 'penggalang').length;
    const t = kwMembers.filter(a => a.golongan === 'penegak').length;
    const d = kwMembers.filter(a => a.golongan === 'pandega').length;
    const dw = kwMembers.filter(a => a.golongan === 'dewasa').length;
    const pel = countPelatih(kwMembers);
    const jk = countJk(kwMembers);
    const tot = kwMembers.length;

    sumGudep += kwGudeps.length;
    sumCS += cs; sumS += s; sumG += g; sumT += t; sumD += d; sumDw += dw;
    sumPel += pel; sumL += jk.l; sumP += jk.p; sumTot += tot;

    const statusBadge = kw.status === 'aktif'
      ? '<span style="color:#15803d; font-weight:bold;">Aktif</span>'
      : kw.status === 'transisi'
        ? '<span style="color:#b45309; font-weight:bold;">Transisi</span>'
        : '<span style="color:#b91c1c; font-weight:bold;">Non-Aktif</span>';

    tableRowsHtml += `
      <tr>
        <td style="text-align: center;">${index + 1}</td>
        <td><strong>${kw.nama_kecamatan}</strong></td>
        <td style="text-align: center;">${statusBadge}</td>
        <td>${kw.ketua && kw.ketua !== '-' ? kw.ketua : '-'}</td>
        <td style="text-align: center; font-size: 9.5px;">${kw.masa_khidmat || '-'}</td>
        <td style="text-align: right;">${kwGudeps.length}</td>
        <td style="text-align: right;">${s}</td>
        <td style="text-align: right;">${g}</td>
        <td style="text-align: right;">${t}</td>
        <td style="text-align: right;">${d}</td>
        <td style="text-align: right;">${dw}</td>
        <td style="text-align: right; color:#0f766e; font-weight:bold;">${pel}</td>
        <td style="text-align: right; color:#1d4ed8;">${jk.l}</td>
        <td style="text-align: right; color:#be185d;">${jk.p}</td>
        <td style="text-align: right; font-weight: 900; background-color:#f8fafc;">${tot}</td>
      </tr>
    `;
  });

  const grandTotalRowHtml = `
    <tr style="background-color: #e2e8f0; font-weight: 900; font-size: 10.5px; border-top: 2px solid #000; border-bottom: 4px double #000;">
      <td></td>
      <td colspan="4" style="text-transform: uppercase; letter-spacing: 0.5px;">TOTAL KESELURUHAN (39 KWARRAN)</td>
      <td style="text-align: right;">${sumGudep}</td>
      <td style="text-align: right;">${sumS}</td>
      <td style="text-align: right;">${sumG}</td>
      <td style="text-align: right;">${sumT}</td>
      <td style="text-align: right;">${sumD}</td>
      <td style="text-align: right;">${sumDw}</td>
      <td style="text-align: right; color:#0f766e;">${sumPel}</td>
      <td style="text-align: right; color:#1d4ed8;">${sumL}</td>
      <td style="text-align: right; color:#be185d;">${sumP}</td>
      <td style="text-align: right; font-size: 11.5px;">${sumTot}</td>
    </tr>
  `;

  const htmlContent = `
    <!DOCTYPE html>
    <html lang="id">
    <head>
      <meta charset="utf-8" />
      <title>Laporan Rekapitulasi Kwartir Ranting - Kwarcab Tasikmalaya</title>
      <style>
        * { box-sizing: border-box; }
        body {
          font-family: 'Times New Roman', Times, serif;
          color: #000;
          background-color: #fff;
          margin: 0;
          padding: 20px;
          line-height: 1.3;
          font-size: 10px;
        }
        .no-print-bar {
          position: sticky;
          top: 0;
          z-index: 100;
          background: #0f172a;
          color: #fff;
          padding: 10px 18px;
          border-radius: 10px;
          margin-bottom: 20px;
          display: flex;
          align-items: center;
          justify-content: space-between;
          box-shadow: 0 4px 12px rgba(0,0,0,0.15);
        }
        .no-print-bar button {
          cursor: pointer;
          font-weight: bold;
          font-size: 11px;
          padding: 6px 14px;
          border-radius: 6px;
          border: none;
          transition: all 0.2s;
        }
        .btn-print { background-color: #15803d; color: white; margin-right: 8px; }
        .btn-print:hover { background-color: #166534; }
        .btn-close { background-color: #334155; color: white; }
        .btn-close:hover { background-color: #475569; }

        .kop-container {
          display: flex;
          align-items: center;
          justify-content: space-between;
          border-bottom: 4px double #111;
          padding-bottom: 6px;
          margin-bottom: 12px;
        }
        .kop-logo-left { width: 55px; height: auto; }
        .kop-logo-right { width: 70px; height: auto; }
        .kop-center { text-align: center; flex: 1; padding: 0 14px; }
        .kop-center h2 {
          font-family: Arial, sans-serif;
          font-size: 13px;
          font-weight: bold;
          margin: 0;
          letter-spacing: 1.5px;
          color: #111;
        }
        .kop-center h1 {
          font-size: 20px;
          font-weight: 900;
          margin: 2px 0;
          letter-spacing: -0.5px;
          color: #000;
        }
        .kop-center p {
          font-size: 10px;
          font-style: italic;
          margin: 0;
          color: #333;
        }

        .title-block {
          text-align: center;
          margin-bottom: 12px;
        }
        .title-block h3 {
          font-family: Arial, sans-serif;
          font-size: 13px;
          font-weight: 800;
          text-transform: uppercase;
          letter-spacing: 0.5px;
          margin: 0 0 2px 0;
          text-decoration: underline;
        }
        .title-block p {
          margin: 1px 0;
          font-size: 10px;
          color: #444;
        }

        .badge-grid {
          display: flex;
          gap: 10px;
          margin-bottom: 14px;
        }
        .badge-card {
          flex: 1;
          border: 1px solid #cbd5e1;
          border-radius: 6px;
          padding: 6px 10px;
          background: #f8fafc;
          text-align: center;
        }
        .badge-card .num {
          font-family: Arial, sans-serif;
          font-size: 15px;
          font-weight: 900;
          color: #15803d;
        }
        .badge-card .lbl {
          font-size: 8.5px;
          font-weight: bold;
          text-transform: uppercase;
          color: #475569;
        }

        table {
          width: 100%;
          border-collapse: collapse;
          margin-bottom: 16px;
          font-size: 9px;
        }
        th, td {
          border: 1px solid #444;
          padding: 4px 5px;
        }
        th {
          background-color: #f1f5f9;
          font-weight: bold;
          text-align: center;
          text-transform: uppercase;
          font-size: 8.5px;
        }

        .signature-section {
          margin-top: 24px;
          display: flex;
          justify-content: space-between;
          page-break-inside: avoid;
        }
        .signature-box {
          width: 250px;
          text-align: center;
          font-size: 10px;
        }
        .signature-space { height: 60px; }
        .signature-name {
          font-weight: bold;
          text-decoration: underline;
        }

        @media print {
          @page {
            size: A4 landscape;
            margin: 10mm 12mm 12mm 12mm;
          }
          body { padding: 0; }
          .no-print-bar { display: none !important; }
        }
      </style>
    </head>
    <body>
      <div class="no-print-bar">
        <div>
          <strong style="font-size: 12px;">Pratinjau Dokumen Rekap Kwartir Ranting</strong>
          <span style="font-size: 10.5px; opacity: 0.8; margin-left: 8px;">Pilih opsi 'Save as PDF' di dialog cetak browser untuk menyimpan file PDF.</span>
        </div>
        <div>
          <button class="btn-print" onclick="window.print()">Cetak / Simpan PDF</button>
          <button class="btn-close" onclick="window.close()">Tutup</button>
        </div>
      </div>

      <!-- KOP SURAT RESMI -->
      <div class="kop-container">
        <div style="width: 60px; text-align: left;">
          <img src="/tunas.png" class="kop-logo-left" alt="Tunas Kelapa" />
        </div>
        <div class="kop-center">
          <h2>GERAKAN PRAMUKA</h2>
          <h1>KWARTIR CABANG KABUPATEN TASIKMALAYA</h1>
          <p>Sekretariat: Jln. Dalem Wirawangsa KM 1 Tasikmalaya 46462 • Jawa Barat</p>
        </div>
        <div style="width: 70px; text-align: right;">
          <img src="/wosm.png" class="kop-logo-right" alt="WOSM" />
        </div>
      </div>

      <!-- JUDUL LAPORAN -->
      <div class="title-block">
        <h3>REKAPITULASI DATA KWARTIR RANTING &amp; DISTRIBUSI KEANGGOTAAN</h3>
        <p>Wilayah: Kwartir Cabang Kabupaten Tasikmalaya (39 Kecamatan) &nbsp;|&nbsp; Tanggal: ${todayStr}</p>
      </div>

      <!-- HIGHLIGHT KARTU STATISTIK -->
      <div class="badge-grid">
        <div class="badge-card">
          <div class="num">${allKwarran.length}</div>
          <div class="lbl">Total Kwartir Ranting</div>
        </div>
        <div class="badge-card">
          <div class="num" style="color: #0284c7;">${gudepList.length}</div>
          <div class="lbl">Total Gugus Depan</div>
        </div>
        <div class="badge-card">
          <div class="num" style="color: #15803d;">${totalAnggotaAll}</div>
          <div class="lbl">Total Anggota (L: ${allJk.l} • P: ${allJk.p})</div>
        </div>
        <div class="badge-card">
          <div class="num" style="color: #7c3aed;">${totalPelatih}</div>
          <div class="lbl">Pelatih Terverifikasi</div>
        </div>
      </div>

      <!-- TABEL REKAPITULASI -->
      <table>
        <thead>
          <tr>
            <th rowspan="2" style="width: 3%;">No</th>
            <th rowspan="2" style="width: 14%;">Kwartir Ranting</th>
            <th rowspan="2" style="width: 6%;">Status</th>
            <th rowspan="2" style="width: 17%;">Ketua Kwarran</th>
            <th rowspan="2" style="width: 9%;">Masa Khidmat</th>
            <th rowspan="2" style="width: 5%;">Gudep</th>
            <th colspan="5" style="background-color: #e2e8f0;">Peserta Didik Muda</th>
            <th rowspan="2" style="width: 6%;">Dewasa</th>
            <th rowspan="2" style="width: 5%;">Pelatih</th>
            <th colspan="2" style="background-color: #e2e8f0;">Gender</th>
            <th rowspan="2" style="width: 7%; background-color: #cbd5e1;">Total</th>
          </tr>
          <tr>
            <th style="width: 4%;">S</th>
            <th style="width: 4%;">G</th>
            <th style="width: 4%;">T</th>
            <th style="width: 4%;">D</th>
            <th style="width: 4%;">Total PD</th>
            <th style="width: 4%;">L</th>
            <th style="width: 4%;">P</th>
          </tr>
        </thead>
        <tbody>
          ${tableRowsHtml}
          ${grandTotalRowHtml}
        </tbody>
      </table>

      <!-- PENGESAHAN TANDA TANGAN -->
      <div class="signature-section">
        <div class="signature-box">
          <p>Mengetahui,</p>
          <p style="font-weight: bold;">Ketua Kwartir Cabang</p>
          <div class="signature-space"></div>
          <p class="signature-name">${ketuaNama}</p>
          <p>Kwartir Cabang Kab. Tasikmalaya</p>
        </div>

        <div class="signature-box">
          <p>Tasikmalaya, ${todayStr}</p>
          <p style="font-weight: bold;">Sekretaris Kwartir Cabang</p>
          <div class="signature-space"></div>
          <p class="signature-name">${sekretarisNama}</p>
          <p>Sekretariat Kwarcab</p>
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
