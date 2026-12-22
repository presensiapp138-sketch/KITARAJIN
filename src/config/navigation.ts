/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { UserRole } from '../types';

export interface NavItem {
  id: string;
  label: string;
  iconName: string;
  badge?: string;
  description: string;
  roles: UserRole[];
  group: 'utama' | 'operasional' | 'manajemen' | 'pengaturan';
}

export const NAVIGATION_ITEMS: NavItem[] = [
  // Utama
  {
    id: 'dashboard',
    label: 'Dashboard',
    iconName: 'LayoutDashboard',
    description: 'Ringkasan presensi harian, grafik kehadiran, dan status hari ini.',
    roles: ['kepala_sekolah', 'admin', 'karyawan'],
    group: 'utama',
  },
  {
    id: 'presensi',
    label: 'Presensi Mandiri',
    iconName: 'Camera',
    badge: 'Wajib',
    description: 'Presensi masuk & pulang dengan verifikasi wajah aktif dan GPS radius.',
    roles: ['kepala_sekolah', 'admin', 'karyawan'],
    group: 'utama',
  },
  {
    id: 'rekam_wajah',
    label: 'Perekaman Wajah',
    iconName: 'ScanFace',
    description: 'Minta izin Admin dan rekam foto wajah berkualitas tinggi ke Google Drive.',
    roles: ['kepala_sekolah', 'admin', 'karyawan'],
    group: 'utama',
  },
  {
    id: 'riwayat',
    label: 'Riwayat Presensi',
    iconName: 'CalendarCheck',
    description: 'Histori presensi harian, mingguan, dan bulanan.',
    roles: ['kepala_sekolah', 'admin', 'karyawan'],
    group: 'utama',
  },

  // Operasional
  {
    id: 'izin',
    label: 'Pengajuan Izin',
    iconName: 'FileText',
    description: 'Pengajuan dan persetujuan izin, sakit, serta dinas luar.',
    roles: ['kepala_sekolah', 'admin', 'karyawan'],
    group: 'operasional',
  },
  {
    id: 'tugas',
    label: 'Tugas & Dokumentasi',
    iconName: 'ClipboardList',
    description: 'Distribusi tugas staf dan unggah foto dokumentasi kegiatan.',
    roles: ['kepala_sekolah', 'admin', 'karyawan'],
    group: 'operasional',
  },
  {
    id: 'laporan',
    label: 'Laporan Rekap',
    iconName: 'BarChart3',
    description: 'Rekapitulasi kehadiran harian, mingguan, bulanan, dan ekspor data.',
    roles: ['kepala_sekolah', 'admin', 'karyawan'],
    group: 'operasional',
  },

  // Manajemen
  {
    id: 'database_wajah',
    label: 'Database Wajah',
    iconName: 'ScanFace',
    badge: 'Admin & KS',
    description: 'Perekaman biometrik wajah dan validasi dataset wajah seluruh staf/karyawan sekolah.',
    roles: ['admin', 'kepala_sekolah'],
    group: 'manajemen',
  },
  {
    id: 'karyawan_users',
    label: 'Kelola Karyawan & Sesi',
    iconName: 'Users',
    description: 'Data pegawai, aturan jam mulai & pulang per sesi, dan penugasan karyawan Sesi 1, 2, 3.',
    roles: ['kepala_sekolah', 'admin'],
    group: 'manajemen',
  },
  {
    id: 'lokasi',
    label: 'Lokasi & Radius',
    iconName: 'MapPin',
    badge: 'Khusus KS',
    description: 'Titik koordinat GPS sekolah dan batas radius presensi (Wewenang eksklusif Kepala Sekolah).',
    roles: ['kepala_sekolah'], // Admin DILARANG atur lokasi & radius
    group: 'manajemen',
  },
  {
    id: 'admin_users',
    label: 'Kelola Admin',
    iconName: 'ShieldCheck',
    badge: 'Khusus KS',
    description: 'Manajemen akun admin sekolah dan wewenang operasional.',
    roles: ['kepala_sekolah'],
    group: 'manajemen',
  },

  // Pengaturan & Audit
  {
    id: 'audit_logs',
    label: 'Log Audit Admin',
    iconName: 'ShieldAlert',
    description: 'Catatan transparansi seluruh aktivitas dan perubahan data penting.',
    roles: ['kepala_sekolah'],
    group: 'pengaturan',
  },
  {
    id: 'cek_sistem',
    label: 'Cek & Perbaikan Sheet',
    iconName: 'Activity',
    badge: 'Superadmin',
    description: 'Uji koneksi ke Google Sheets, Google Drive, cek & perbaiki ketidaksinkronan struktur Sheet.',
    roles: ['superadmin'],
    group: 'pengaturan',
  },
  {
    id: 'pengaturan',
    label: 'Pengaturan & Sheets',
    iconName: 'Settings',
    badge: 'Superadmin',
    description: 'Tautan Apps Script Web App, Token Rahasia, profil sekolah, dan aturan verifikasi.',
    roles: ['superadmin'],
    group: 'pengaturan',
  },
];

export function getNavItemsForRole(role: UserRole): NavItem[] {
  return NAVIGATION_ITEMS.filter((item) => item.roles.includes(role));
}
