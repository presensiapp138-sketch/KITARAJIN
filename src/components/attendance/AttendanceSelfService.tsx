/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Camera,
  MapPin,
  Clock,
  CheckCircle,
  XCircle,
  AlertCircle,
  SwitchCamera,
  ShieldCheck,
  CalendarCheck,
  Navigation,
  RefreshCw,
  Sparkles,
  Info,
  History,
  FileCheck,
  Lock,
  X,
  Users,
  UserCheck,
  Calendar,
  Filter,
  Check,
  Sliders,
  Save,
  ScanFace,
} from 'lucide-react';
import { SelfFaceEnrollment } from './SelfFaceEnrollment';
import {
  User,
  AttendanceType,
  AttendanceRecord,
  LocationConfig,
  Schedule,
  Department,
} from '../../types';
import {
  getAllLocations,
  getAllSchedules,
  getAllDepartments,
  updateSchedule,
  getFaceRegistryByUserId,
  getAllFaceRegistry,
  recordAttendance,
  getAttendanceForUser,
  getAllAttendanceRecords,
  getAllUsers,
  getAppSettings,
  groupAttendanceByDateAndUser,
  getLocalDateString,
} from '../../services/storage';
import {
  analyzeFaceFromCanvas,
  calculateFaceSimilarity,
  computeDescriptorFromImageUrl,
  detectFaceLiveFromVideo,
  ensureFaceModelsLoaded,
  findBestOtherMatch,
  isBiometricEmbedding,
  LiveFaceDetectionResult,
  OtherFaceCandidate,
} from '../../services/faceService';
import { fetchFacePhotoUrl } from '../../services/appsScriptSync';
import {
  acquireCameraStream,
  attachStreamToVideo,
  captureVideoFrameToCanvas,
  formatCameraError,
  stopCameraStream,
} from '../../services/cameraService';
import { TimeInput24 } from '../common/TimeInput24';

interface AttendanceSelfServiceProps {
  currentUser: User;
  initialTab?: 'presensi' | 'riwayat' | 'rekam_wajah';
}

// Rumus Haversine untuk kalkulasi jarak GPS
function calculateHaversineDistance(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371e3;
  const φ1 = (lat1 * Math.PI) / 180;
  const φ2 = (lat2 * Math.PI) / 180;
  const Δφ = ((lat2 - lat1) * Math.PI) / 180;
  const Δλ = ((lon2 - lon1) * Math.PI) / 180;

  const a =
    Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return Math.round(R * c);
}

export const AttendanceSelfService: React.FC<AttendanceSelfServiceProps> = ({
  currentUser,
  initialTab = 'presensi',
}) => {
  const [attendanceType, setAttendanceType] = useState<AttendanceType>('masuk');
  const [activeLocation, setActiveLocation] = useState<LocationConfig | null>(null);
  const [userSchedule, setUserSchedule] = useState<Schedule | null>(null);
  const [allSchedules, setAllSchedules] = useState<Schedule[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [liveUser, setLiveUser] = useState<User>(currentUser);
  const [allAttendanceRecords, setAllAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [userRecords, setUserRecords] = useState<AttendanceRecord[]>([]);
  const [activeTab, setActiveTab] = useState<'presensi' | 'riwayat' | 'rekam_wajah'>(initialTab);
  const [previewPhoto, setPreviewPhoto] = useState<{ url: string; title: string } | null>(null);

  // Riwayat State (Bisa cek hari ini maupun hari sebelumnya)
  const [historyScope, setHistoryScope] = useState<'self' | 'team'>('self');
  const [selectedStaffId, setSelectedStaffId] = useState<string>('all');
  const [dateFilterPreset, setDateFilterPreset] = useState<'all' | 'today' | 'yesterday' | 'custom'>('today');
  const [customDate, setCustomDate] = useState<string>(() => getLocalDateString());

  // GPS State
  const [deviceCoords, setDeviceCoords] = useState<{ lat: number; lng: number; accuracy: number } | null>(null);
  const [gpsDistance, setGpsDistance] = useState<number | null>(null);
  const [isInsideRadius, setIsInsideRadius] = useState<boolean>(false);
  const [isLocating, setIsLocating] = useState<boolean>(false);
  const [gpsError, setGpsError] = useState<string | null>(null);

  // Camera & Live Face Detection State
  const [cameraFacing, setCameraFacing] = useState<'user' | 'environment'>('user');
  const [isCameraActive, setIsCameraActive] = useState<boolean>(false);
  const [isCameraStarting, setIsCameraStarting] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraRetryTick, setCameraRetryTick] = useState<number>(0);
  const [liveDetection, setLiveDetection] = useState<LiveFaceDetectionResult | null>(null);
  const [autoSubmitOnMatch, setAutoSubmitOnMatch] = useState<boolean>(false);
  const [capturedSnapshot, setCapturedSnapshot] = useState<string | null>(null);
  const [faceMismatchAlert, setFaceMismatchAlert] = useState<{ title: string; detail: string } | null>(null);
  const [resolvedReferenceEmbedding, setResolvedReferenceEmbedding] = useState<number[] | null>(null);
  const [isRegisteredActive, setIsRegisteredActive] = useState<boolean>(false);
  const [isResolvingReference, setIsResolvingReference] = useState<boolean>(false);
  const [referenceError, setReferenceError] = useState<boolean>(false);
  const [faceRegistryVersion, setFaceRegistryVersion] = useState<number>(0);

  // Processing & Feedback State
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [resultMessage, setResultMessage] = useState<{
    type: 'success' | 'error';
    title: string;
    description: string;
    details?: string;
  } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequestIdRef = useRef<number>(0);
  const lastAutoSubmitAttemptRef = useRef<number>(0);
  const isSubmittingRef = useRef<boolean>(false);

  // Live Clock Ticker untuk validasi aturan jam presensi real-time
  const [currentNow, setCurrentNow] = useState<Date>(new Date());

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentNow(new Date());
    }, 1000);
    const handleBatchResult = (ev: Event) => {
      const rejected = (ev as CustomEvent)?.detail?.rejected as Array<{ userId?: string; reason: string }> | undefined;
      if (rejected && rejected.length > 0) {
        const myRejection = rejected.find((r) => !r.userId || r.userId === currentUser.id) || rejected[0];
        if (myRejection?.reason) {
          setResultMessage({
            type: 'error',
            title: 'Presensi Ditolak Server',
            description: myRejection.reason,
          });
        }
      }
    };
    window.addEventListener('kitarajin_attendance_batch_result', handleBatchResult);
    return () => {
      clearInterval(timer);
      window.removeEventListener('kitarajin_attendance_batch_result', handleBatchResult);
    };
  }, [currentUser.id]);

  // Status Pemilihan Sesi Wajib Oleh Karyawan
  const [hasUserExplicitlySelectedSession, setHasUserExplicitlySelectedSession] = useState<boolean>(false);

  // Quick Edit Jam Sesi Khusus Admin & Kepala Sekolah
  const [isQuickSessionEditOpen, setIsQuickSessionEditOpen] = useState(false);
  const [quickCheckInStart, setQuickCheckInStart] = useState('');
  const [quickCheckInDeadline, setQuickCheckInDeadline] = useState('');
  const [quickCheckOutStart, setQuickCheckOutStart] = useState('');
  const [quickCheckOutEnd, setQuickCheckOutEnd] = useState('');
  const [isSavingQuickSession, setIsSavingQuickSession] = useState(false);

  const openQuickSessionEdit = (sch?: Schedule | null) => {
    const target = sch || userSchedule;
    if (!target) return;
    setQuickCheckInStart(target.checkInStart || '06:00');
    setQuickCheckInDeadline(target.checkInDeadline || '07:30');
    setQuickCheckOutStart(target.checkOutStart || '11:30');
    setQuickCheckOutEnd(target.checkOutEnd || '13:00');
    setIsQuickSessionEditOpen(true);
  };

  const handleSaveQuickSessionTimes = (e: React.FormEvent) => {
    e.preventDefault();
    if (!userSchedule) return;
    setIsSavingQuickSession(true);
    const res = updateSchedule(currentUser, userSchedule.id, {
      checkInStart: quickCheckInStart,
      checkInDeadline: quickCheckInDeadline,
      checkOutStart: quickCheckOutStart,
      checkOutEnd: quickCheckOutEnd,
    });
    setIsSavingQuickSession(false);
    if (res.success) {
      loadData();
      setIsQuickSessionEditOpen(false);
      setResultMessage({
        type: 'success',
        title: 'Tersimpan',
        description: 'Tersimpan',
      });
    } else {
      setResultMessage({
        type: 'error',
        title: 'Gagal Menyimpan Jam Sesi',
        description: res.message,
      });
    }
  };

  // Filter sesi yang berlaku khusus untuk pengguna ini sesuai pengaturan Admin/Kepala Sekolah
  const userAllowedSchedules = useMemo(() => {
    const activeSchedules = allSchedules.filter((s) => s.isActive !== false);
    const assignedIds = liveUser.assignedSessionIds || [];
    if (assignedIds.length > 0) {
      return activeSchedules.filter((s) => assignedIds.includes(s.id));
    }
    return activeSchedules;
  }, [allSchedules, liveUser.assignedSessionIds]);

  // Evaluasi kepatuhan jam presensi terhadap jadwal kerja / sesi aktif
  const getScheduleStatus = () => {
    if (!userSchedule) {
      return {
        allowed: false,
        statusType: 'no_session',
        badge: 'Sesi Belum Dipilih / Tidak Tersedia',
        color: 'rose',
        reason: 'Akun Anda belum memiliki sesi aktif atau belum memilih sesi presensi yang ditugaskan.',
      };
    }

    const hours = String(currentNow.getHours()).padStart(2, '0');
    const mins = String(currentNow.getMinutes()).padStart(2, '0');
    const curTime = `${hours}:${mins}`;

    if (attendanceType === 'masuk') {
      if (curTime < userSchedule.checkInStart) {
        return {
          allowed: false,
          statusType: 'early_in',
          badge: `${userSchedule.sessionName || userSchedule.name} • Belum Dibuka`,
          color: 'rose',
          reason: `Presensi MASUK ${userSchedule.sessionName || userSchedule.name} belum dibuka.`,
        };
      }
      if (curTime >= userSchedule.checkOutStart) {
        return {
          allowed: false,
          statusType: 'closed_in',
          badge: `${userSchedule.sessionName || userSchedule.name} • Masuk Berakhir`,
          color: 'rose',
          reason: `Waktu presensi MASUK ${userSchedule.sessionName || userSchedule.name} sudah ditutup dan beralih ke sesi pulang.`,
        };
      }
      if (curTime <= userSchedule.checkInDeadline) {
        return {
          allowed: true,
          statusType: 'on_time',
          badge: `${userSchedule.sessionName || userSchedule.name} • Masuk Tepat Waktu`,
          color: 'emerald',
          reason: `Presensi masuk ${userSchedule.sessionName || userSchedule.name} berstatus tepat waktu.`,
        };
      }
      return {
        allowed: true,
        statusType: 'late',
        badge: `${userSchedule.sessionName || userSchedule.name} • Masuk Terlambat`,
        color: 'amber',
        reason: `Presensi masuk ${userSchedule.sessionName || userSchedule.name} dicatat sebagai TERLAMBAT.`,
      };
    } else {
      // Presensi Pulang
      if (curTime < userSchedule.checkOutStart) {
        return {
          allowed: false,
          statusType: 'early_out',
          badge: `${userSchedule.sessionName || userSchedule.name} • Pulang Belum Dibuka`,
          color: 'rose',
          reason: `Presensi PULANG ${userSchedule.sessionName || userSchedule.name} belum dibuka.`,
        };
      }
      if (userSchedule.checkOutEnd && curTime > userSchedule.checkOutEnd) {
        return {
          allowed: false,
          statusType: 'closed_out',
          badge: `${userSchedule.sessionName || userSchedule.name} • Sesi Pulang Berakhir`,
          color: 'rose',
          reason: `Waktu presensi PULANG ${userSchedule.sessionName || userSchedule.name} telah berakhir.`,
        };
      }
      return {
        allowed: true,
        statusType: 'open_out',
        badge: `${userSchedule.sessionName || userSchedule.name} • Sesi Pulang Aktif`,
        color: 'indigo',
        reason: `Presensi pulang ${userSchedule.sessionName || userSchedule.name} sah dan dapat diajukan sekarang.`,
      };
    }
  };

  const loadData = () => {
    const locations = getAllLocations();
    const activeLoc = locations.find((l) => l.isActive) || locations[0] || null;
    setActiveLocation(activeLoc);

    const schedules = getAllSchedules();
    setAllSchedules(schedules);

    const usersList = getAllUsers();
    const freshestUser = usersList.find((u) => u.id === currentUser.id) || currentUser;
    setLiveUser(freshestUser);
    setAllUsers(usersList);

    const userRecordsList = getAttendanceForUser(currentUser.id);
    setUserRecords(userRecordsList);
    setDepartments(getAllDepartments());
    setAllAttendanceRecords(getAllAttendanceRecords());

    const assignedIds = freshestUser.assignedSessionIds || [];
    const allowed = assignedIds.length > 0 ? schedules.filter((s) => assignedIds.includes(s.id)) : schedules;

    const now = new Date();
    const todayLocal = getLocalDateString(now);
    const curTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    const isScheduleOpenNow = (s: Schedule) =>
      curTime >= s.checkInStart && curTime <= (s.checkOutEnd || '23:59');

    if (allowed.length === 1) {
      const single = allowed[0];
      setUserSchedule(single);
      setHasUserExplicitlySelectedSession(true);
      const hasMasuk = userRecordsList.some(
        (r) => r.date === todayLocal && r.type === 'masuk' && r.sessionId === single.id
      );
      const hasPulang = userRecordsList.some(
        (r) => r.date === todayLocal && r.type === 'pulang' && r.sessionId === single.id
      );
      if (hasMasuk && !hasPulang) {
        setAttendanceType('pulang');
      } else if (!hasMasuk && curTime >= single.checkOutStart && curTime <= (single.checkOutEnd || '23:59')) {
        setAttendanceType('pulang');
      } else {
        setAttendanceType('masuk');
      }
    } else if (allowed.length > 1) {
      setUserSchedule((prev) => {
        if (prev && allowed.some((s) => s.id === prev.id)) {
          return allowed.find((s) => s.id === prev.id) || prev;
        }
        // Prioritaskan sesi yang sedang buka saat ini, atau sesi pertama yang ditugaskan
        const openNow = allowed.find(isScheduleOpenNow);
        if (openNow) {
          setHasUserExplicitlySelectedSession(true);
          const hasMasuk = userRecordsList.some(
            (r) => r.date === todayLocal && r.type === 'masuk' && r.sessionId === openNow.id
          );
          const hasPulang = userRecordsList.some(
            (r) => r.date === todayLocal && r.type === 'pulang' && r.sessionId === openNow.id
          );
          if (hasMasuk && !hasPulang) {
            setAttendanceType('pulang');
          }
          return openNow;
        }
        return allowed[0] || null;
      });
    } else {
      setUserSchedule(null);
      setHasUserExplicitlySelectedSession(false);
    }
  };

  useEffect(() => {
    loadData();
    detectDeviceLocation();

    const handleSync = () => {
      loadData();
      setFaceRegistryVersion((v) => v + 1);
    };
    window.addEventListener('kitarajin_cloud_sync', handleSync);
    window.addEventListener('kitarajin_settings_updated', handleSync);
    window.addEventListener('storage', handleSync);

    return () => {
      window.removeEventListener('kitarajin_cloud_sync', handleSync);
      window.removeEventListener('kitarajin_settings_updated', handleSync);
      window.removeEventListener('storage', handleSync);
    };
  }, [currentUser.id]);

  // Kelola lifecycle kamera presensi secara aman (otomatis menyambung saat masuk tab Kamera & GPS dan lepas saat pindah tab)
  useEffect(() => {
    if (activeTab !== 'presensi') {
      cameraRequestIdRef.current++;
      stopCameraStream(streamRef.current, videoRef.current);
      streamRef.current = null;
      setIsCameraActive(false);
      setLiveDetection(null);
      return;
    }

    let cancelled = false;
    const reqId = ++cameraRequestIdRef.current;

    const bootCamera = async () => {
      stopCameraStream(streamRef.current, videoRef.current);
      streamRef.current = null;
      setIsCameraActive(false);
      setIsCameraStarting(true);
      setCameraError(null);
      setLiveDetection(null);

      try {
        const res = await acquireCameraStream(cameraFacing);
        if (cancelled || reqId !== cameraRequestIdRef.current) {
          stopCameraStream(res.stream);
          return;
        }
        streamRef.current = res.stream;

        if (videoRef.current) {
          const ready = await attachStreamToVideo(videoRef.current, res.stream);
          if (!cancelled && reqId === cameraRequestIdRef.current) {
            setIsCameraActive(ready);
            if (!ready) {
              setCameraError('Stream kamera terbuka namun gambar belum tampil. Klik Buka Kamera Ulang.');
            }
          }
        }
      } catch (err: any) {
        if (!cancelled && reqId === cameraRequestIdRef.current) {
          stopCameraStream(streamRef.current, videoRef.current);
          streamRef.current = null;
          setIsCameraActive(false);
          setCameraError(formatCameraError(err));
        }
      } finally {
        if (!cancelled && reqId === cameraRequestIdRef.current) {
          setIsCameraStarting(false);
        }
      }
    };

    bootCamera();

    return () => {
      cancelled = true;
      cameraRequestIdRef.current++;
      stopCameraStream(streamRef.current, videoRef.current);
      streamRef.current = null;
    };
  }, [activeTab, cameraFacing, cameraRetryTick, currentUser.id]);

  // Preload model biometrik wajah 128-D & siapkan descriptor referensi milik user login
  useEffect(() => {
    if (activeTab !== 'presensi') return;
    let cancelled = false;

    const hydrateReference = async () => {
      const reg = getFaceRegistryByUserId(currentUser.id);
      if (!reg || !reg.isActive) {
        if (!cancelled) {
          setIsRegisteredActive(false);
          setResolvedReferenceEmbedding(null);
          setIsResolvingReference(false);
          setReferenceError(false);
        }
        return;
      }

      if (!cancelled) {
        setIsRegisteredActive(true);
        setReferenceError(false);
      }

      // Pastikan model biometrik termuat terlebih dahulu
      await ensureFaceModelsLoaded();
      if (cancelled) return;

      // Jika data di database sudah berformat 128-D, pakai langsung
      if (isBiometricEmbedding(reg.faceEmbedding)) {
        setResolvedReferenceEmbedding(reg.faceEmbedding);
        setIsResolvingReference(false);
        setReferenceError(false);
        return;
      }

      // Upgrade otomatis di memori dari foto terdaftar / Google Drive jika masih format lama 32-D
      setIsResolvingReference(true);
      setResolvedReferenceEmbedding(null);
      try {
        let photoUrl = reg.registeredPhotoRef || '';
        if (!photoUrl && reg.registeredPhotoFileId) {
          photoUrl = (await fetchFacePhotoUrl(reg.registeredPhotoFileId)) || '';
        }
        if (cancelled) return;
        if (!photoUrl) {
          setReferenceError(true);
          return;
        }
        const cacheKey = `${reg.userId}:${reg.updatedAt || reg.registeredPhotoFileId || ''}`;
        const extracted = await computeDescriptorFromImageUrl(photoUrl, cacheKey);
        if (cancelled) return;
        if (extracted && isBiometricEmbedding(extracted.embedding)) {
          setResolvedReferenceEmbedding(extracted.embedding);
          setReferenceError(false);
        } else {
          setReferenceError(true);
        }
      } catch {
        if (!cancelled) setReferenceError(true);
      } finally {
        if (!cancelled) setIsResolvingReference(false);
      }
    };

    hydrateReference();
    return () => {
      cancelled = true;
    };
  }, [activeTab, currentUser.id, faceRegistryVersion]);

  // Daftar kandidat wajah 128-D akun lain untuk deteksi wajah milik orang lain
  const otherFaceCandidates = useMemo<OtherFaceCandidate[]>(() => {
    return getAllFaceRegistry()
      .filter((f) => f.isActive && f.userId !== currentUser.id && isBiometricEmbedding(f.faceEmbedding))
      .map((f) => ({
        userId: f.userId,
        userName: f.userName,
        embedding: f.faceEmbedding,
      }));
  }, [currentUser.id, faceRegistryVersion]);

  // Deteksi wajah REAL-TIME 128-D langsung pada kamera presensi (420ms interval)
  useEffect(() => {
    if (activeTab !== 'presensi' || !isCameraActive) return;

    let cancelled = false;
    let isScanning = false;

    const scanFrame = async () => {
      if (cancelled || isScanning || !videoRef.current) return;
      isScanning = true;
      try {
        const settings = getAppSettings();
        const res = await detectFaceLiveFromVideo(videoRef.current, {
          mirrorHorizontal: cameraFacing === 'user',
          referenceEmbedding: resolvedReferenceEmbedding || undefined,
          otherCandidates: otherFaceCandidates,
          minMatchThreshold: settings.minFaceMatchThreshold || 0.75,
          requireRegistration: true,
          isRegistered: isRegisteredActive,
          isResolvingReference,
          referenceError,
        });
        if (!cancelled && res) {
          setLiveDetection(res);
          if (res.status === 'match' && res.isMatch) {
            setFaceMismatchAlert(null);
          }
        }
      } finally {
        isScanning = false;
      }
    };

    scanFrame();
    const timer = setInterval(scanFrame, 420);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [
    activeTab,
    isCameraActive,
    cameraFacing,
    currentUser.id,
    resolvedReferenceEmbedding,
    isRegisteredActive,
    isResolvingReference,
    referenceError,
    otherFaceCandidates,
  ]);

  // Otomatis atur tombol Masuk vs Pulang saat karyawan memilih sesi
  const handleSelectSession = (sched: Schedule) => {
    setUserSchedule(sched);
    setHasUserExplicitlySelectedSession(true);
    setResultMessage(null);
    const today = getLocalDateString(currentNow);
    const hasMasuk = userRecords.some((r) => r.date === today && r.type === 'masuk' && r.sessionId === sched.id);
    const hasPulang = userRecords.some((r) => r.date === today && r.type === 'pulang' && r.sessionId === sched.id);
    const curTime = `${String(currentNow.getHours()).padStart(2, '0')}:${String(currentNow.getMinutes()).padStart(2, '0')}`;

    if (hasMasuk && !hasPulang) {
      setAttendanceType('pulang');
    } else if (!hasMasuk && curTime >= sched.checkOutStart && (!sched.checkOutEnd || curTime <= sched.checkOutEnd)) {
      setAttendanceType('pulang');
    } else {
      setAttendanceType('masuk');
    }
  };

  // Update jarak setiap kali koordinat GPS atau lokasi berubah
  useEffect(() => {
    if (deviceCoords && activeLocation) {
      const dist = calculateHaversineDistance(
        deviceCoords.lat,
        deviceCoords.lng,
        activeLocation.latitude,
        activeLocation.longitude
      );
      setGpsDistance(dist);
      setIsInsideRadius(dist <= activeLocation.radiusMeters);
    }
  }, [deviceCoords, activeLocation]);

  const detectDeviceLocation = () => {
    if (!('geolocation' in navigator)) {
      setGpsError('Perangkat peramban Anda tidak mendukung sensor Geolocation GPS.');
      return;
    }

    setIsLocating(true);
    setGpsError(null);

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setDeviceCoords({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
        setIsLocating(false);
      },
      (err) => {
        setIsLocating(false);
        setGpsError('Izin akses lokasi GPS ditolak atau sensor tidak aktif. Harap aktifkan izin lokasi.');
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  };

  const retryCamera = () => {
    setCameraError(null);
    setCameraRetryTick((t) => t + 1);
  };

  const toggleCameraFacing = () => {
    const nextFacing = cameraFacing === 'user' ? 'environment' : 'user';
    setCameraFacing(nextFacing);
  };

  // Submit Presensi
  const handleSubmitAttendance = async () => {
    if (isSubmittingRef.current) return;
    if (!videoRef.current || !isCameraActive) {
      setResultMessage({
        type: 'error',
        title: 'Kamera Belum Siap',
        description: 'Pastikan kamera aktif dan menampilkan wajah Anda sebelum melakukan verifikasi presensi.',
      });
      return;
    }

    if (!userSchedule || !userAllowedSchedules.some((s) => s.id === userSchedule.id)) {
      setResultMessage({
        type: 'error',
        title: 'Sesi Presensi Tidak Valid',
        description:
          userAllowedSchedules.length === 0
            ? 'Akun Anda belum memiliki sesi presensi yang diatur oleh Admin atau Kepala Sekolah.'
            : 'Sesi yang dipilih tidak sesuai dengan jadwal sesi yang diatur untuk akun Anda.',
      });
      return;
    }

    if (!hasUserExplicitlySelectedSession && userAllowedSchedules.length > 1) {
      setResultMessage({
        type: 'error',
        title: 'Wajib Memilih Sesi Terlebih Dahulu',
        description: 'Silakan klik salah satu sesi yang Anda ikuti pada pilihan sesi di atas sebelum melakukan presensi.',
      });
      return;
    }

    const schedStatus = getScheduleStatus();
    if (!schedStatus.allowed) {
      setResultMessage({
        type: 'error',
        title: 'Presensi Ditolak Aturan Jam Sesi',
        description: schedStatus.reason,
      });
      return;
    }

    const now = new Date();
    const todayStr = getLocalDateString(now);
    const alreadySubmitted = userRecords.find(
      (r) => r.date === todayStr && r.type === attendanceType && r.sessionId === userSchedule.id
    );
    if (alreadySubmitted) {
      setResultMessage({
        type: 'error',
        title: 'Sudah Presensi di Sesi Ini',
        description: `Anda sudah melakukan presensi ${attendanceType.toUpperCase()} untuk ${userSchedule.sessionName || userSchedule.name} hari ini.`,
      });
      return;
    }

    const settings = getAppSettings();

    // 1. Validasi Radius GPS
    if (settings.requireStrictGps && !isInsideRadius) {
      setResultMessage({
        type: 'error',
        title: 'Lokasi Berada di Luar Radius',
        description: `Jarak Anda (${gpsDistance !== null ? gpsDistance : 'N/A'}m) melebihi batas radius izin sekolah (${activeLocation?.radiusMeters}m). Presensi ditolak.`,
      });
      return;
    }

    isSubmittingRef.current = true;
    setIsProcessing(true);
    setResultMessage(null);

    try {
      // Pastikan model biometrik 128-D sudah siap
      const modelsOk = await ensureFaceModelsLoaded();
      if (!modelsOk) {
        setFaceMismatchAlert({
          title: 'Pendeteksi Wajah Gagal Dimuat',
          detail: 'Muat ulang halaman atau klik Coba Ulang untuk mengaktifkan verifikasi wajah.',
        });
        setResultMessage({
          type: 'error',
          title: 'Mesin Deteksi Wajah Belum Siap',
          description: 'Model pengenalan wajah belum berhasil dimuat. Silakan coba lagi.',
        });
        return;
      }

      // 2. Capture Frame Kamera dengan orientasi mirror konsisten dengan perekaman wajah
      const canvas = captureVideoFrameToCanvas(videoRef.current, cameraFacing === 'user');
      if (!canvas) {
        setResultMessage({
          type: 'error',
          title: 'Frame Kamera Belum Siap',
          description: 'Kamera sedang menyiapkan gambar. Tunggu sebentar atau klik Buka Kamera Ulang.',
        });
        return;
      }

      const liveFaceAnalysis = await analyzeFaceFromCanvas(canvas);
      setCapturedSnapshot(liveFaceAnalysis.photoDataUrl);

      if (!liveFaceAnalysis.hasFace || !isBiometricEmbedding(liveFaceAnalysis.embedding)) {
        const title = liveFaceAnalysis.multipleFaces
          ? 'Terdeteksi Lebih dari 1 Wajah'
          : 'Wajah Tidak Terdeteksi Jelas';
        setFaceMismatchAlert({
          title,
          detail:
            liveFaceAnalysis.feedbackMessage ||
            'Pastikan hanya 1 wajah pemilik akun terlihat jelas di dalam bingkai.',
        });
        setResultMessage({
          type: 'error',
          title,
          description:
            liveFaceAnalysis.feedbackMessage ||
            'Pastikan wajah terlihat jelas di dalam bingkai oval dan pencahayaan cukup.',
        });
        return;
      }

      // 3. Ambil Database Wajah Terdaftar Pegawai & Descriptor 128-D
      const registeredFace = getFaceRegistryByUserId(currentUser.id);
      if (!registeredFace || !registeredFace.isActive) {
        setFaceMismatchAlert({
          title: 'Wajah Belum Terdaftar',
          detail: 'Data wajah Anda belum aktif di database. Hubungi Admin atau Kepala Sekolah.',
        });
        setResultMessage({
          type: 'error',
          title: 'Wajah Belum Terdaftar / Nonaktif',
          description:
            'Data wajah aktif Anda belum terdaftar di sistem. Hubungi Kepala Sekolah atau Admin untuk perekaman wajah.',
        });
        return;
      }

      let activeRefEmbedding: number[] | null = isBiometricEmbedding(resolvedReferenceEmbedding)
        ? resolvedReferenceEmbedding
        : isBiometricEmbedding(registeredFace.faceEmbedding)
        ? registeredFace.faceEmbedding
        : null;

      if (!activeRefEmbedding) {
        let photoUrl = registeredFace.registeredPhotoRef || '';
        if (!photoUrl && registeredFace.registeredPhotoFileId) {
          photoUrl = (await fetchFacePhotoUrl(registeredFace.registeredPhotoFileId)) || '';
        }
        if (photoUrl) {
          const cacheKey = `${registeredFace.userId}:${registeredFace.updatedAt || registeredFace.registeredPhotoFileId || ''}`;
          const extracted = await computeDescriptorFromImageUrl(photoUrl, cacheKey);
          if (extracted && isBiometricEmbedding(extracted.embedding)) {
            activeRefEmbedding = extracted.embedding;
            setResolvedReferenceEmbedding(extracted.embedding);
            setReferenceError(false);
          }
        }
      }

      if (!activeRefEmbedding) {
        setFaceMismatchAlert({
          title: 'Perlu Registrasi Ulang Wajah',
          detail: 'Data wajah lama di database tidak dapat dicocokkan. Minta Admin/KS memperbarui foto wajah Anda.',
        });
        setResultMessage({
          type: 'error',
          title: 'Data Biometrik Perlu Diperbarui',
          description:
            'Referensi wajah Anda masih format lama dan tidak dapat diverifikasi akurat. Minta Admin atau Kepala Sekolah merekam ulang wajah Anda.',
        });
        return;
      }

      // 4. Hitung Kemiripan Biometrik Wajah 128-D (Ketat)
      const similarityScore = calculateFaceSimilarity(
        liveFaceAnalysis.embedding,
        activeRefEmbedding
      );

      const minMatch = settings.minFaceMatchThreshold || 0.75;
      if (similarityScore < minMatch) {
        const otherMatch = findBestOtherMatch(
          liveFaceAnalysis.embedding,
          otherFaceCandidates,
          minMatch
        );
        const pct = Math.round(similarityScore * 100);
        const minPct = Math.round(minMatch * 100);
        const alertTitle = otherMatch
          ? `Wajah Tidak Sesuai Akun (${pct}%)`
          : `Wajah Tidak Sesuai Database (${pct}%)`;
        const alertDetail = otherMatch
          ? `Wajah terdeteksi milik akun lain. Gunakan wajah pemilik akun (min. ${minPct}%).`
          : `Kecocokan hanya ${pct}% (minimal ${minPct}%). Presensi ditolak karena wajah tidak sesuai.`;

        setFaceMismatchAlert({ title: alertTitle, detail: alertDetail });
        setResultMessage({
          type: 'error',
          title: 'Verifikasi Wajah Tidak Sesuai',
          description: alertDetail,
        });
        return;
      }

      setFaceMismatchAlert(null);

      // 5. Tentukan Status Tepat Waktu atau Terlambat
      const currentHoursMinutes = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

      let status: 'tepat_waktu' | 'terlambat' = 'tepat_waktu';
      if (attendanceType === 'masuk' && userSchedule) {
        if (currentHoursMinutes > userSchedule.checkInDeadline) {
          status = 'terlambat';
        }
      }

      // 6. Simpan Transaksi Presensi (TANPA menyimpan foto - hanya nama, NIP, lokasi, kecocokan wajah & GPS)
      const res = recordAttendance({
        userId: currentUser.id,
        nip: currentUser.nip,
        userName: currentUser.name,
        role: currentUser.role,
        date: todayStr,
        type: attendanceType,
        status,
        latitude: deviceCoords ? deviceCoords.lat : 0,
        longitude: deviceCoords ? deviceCoords.lng : 0,
        distanceFromLocationMeters: gpsDistance || 0,
        locationName: activeLocation?.name || '',
        isLocationValid: isInsideRadius,
        isFaceValid: true,
        faceSimilarityScore: similarityScore,
        photoRef: '',
        deviceInfo: `${navigator.userAgent.substring(0, 50)} • ${cameraFacing}`,
        sessionId: userSchedule.id,
        sessionName: userSchedule.sessionName || userSchedule.name,
        notes: `Sesi: ${userSchedule.sessionName || userSchedule.name}`,
      });

      if (res.success) {
        setAutoSubmitOnMatch(false);
        setResultMessage({
          type: 'success',
          title: `Presensi ${attendanceType.toUpperCase()} Berhasil!`,
          description: `${res.message} Sesi: ${userSchedule.sessionName || userSchedule.name}. Jam: ${now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false })} WIB. Verifikasi Wajah (${Math.round(similarityScore * 100)}%) dan Validasi GPS (${gpsDistance ?? 0}m) Sah.`,
        });
        loadData();
      } else {
        setResultMessage({
          type: 'error',
          title: 'Presensi Gagal',
          description: res.message,
        });
      }
    } finally {
      isSubmittingRef.current = false;
      setIsProcessing(false);
    }
  };

  // Presensi Otomatis Cepat jika pengguna mengaktifkan mode Auto-Presensi & seluruh syarat sesi/GPS/wajah sudah hijau
  useEffect(() => {
    if (!autoSubmitOnMatch || activeTab !== 'presensi' || isProcessing || !isCameraActive) return;
    if (liveDetection?.status !== 'match' || !liveDetection?.isMatch || liveDetection?.multipleFaces) return;
    if (!userSchedule || (!hasUserExplicitlySelectedSession && userAllowedSchedules.length > 1)) return;
    const schedStatus = getScheduleStatus();
    if (!schedStatus.allowed) return;
    const settings = getAppSettings();
    if (settings.requireStrictGps && !isInsideRadius) return;

    const todayStr = getLocalDateString(currentNow);
    const alreadyDone = userRecords.some(
      (r) => r.date === todayStr && r.type === attendanceType && r.sessionId === userSchedule.id
    );
    if (alreadyDone) return;

    const nowMs = Date.now();
    if (nowMs - lastAutoSubmitAttemptRef.current < 3000) return;
    lastAutoSubmitAttemptRef.current = nowMs;
    handleSubmitAttendance();
  }, [autoSubmitOnMatch, activeTab, isProcessing, isCameraActive, liveDetection, userSchedule?.id, attendanceType, isInsideRadius]);

  const getFilteredRecords = () => {
    // Karyawan hanya boleh melihat riwayat presensi pribadi (Request 2)
    const isRestrictedKaryawan = currentUser.role === 'karyawan';
    let records = (isRestrictedKaryawan || historyScope === 'self') ? userRecords : allAttendanceRecords;

    if (!isRestrictedKaryawan && historyScope === 'team' && selectedStaffId !== 'all') {
      records = records.filter((r) => r.userId === selectedStaffId);
    }

    if (dateFilterPreset === 'today') {
      const today = getLocalDateString(currentNow);
      records = records.filter((r) => r.date === today);
    } else if (dateFilterPreset === 'yesterday') {
      const y = new Date(currentNow);
      y.setDate(y.getDate() - 1);
      const yesterday = getLocalDateString(y);
      records = records.filter((r) => r.date === yesterday);
    } else if (dateFilterPreset === 'custom' && customDate) {
      records = records.filter((r) => r.date === customDate);
    }

    return records;
  };

  const filteredHistoryRecords = getFilteredRecords();

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-emerald-800 via-teal-900 to-slate-900 text-white rounded-3xl p-6 sm:p-8 shadow-xl relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 relative z-10">
          <div>
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-400/30 text-emerald-300 text-xs font-semibold mb-3">
              <Camera className="w-3.5 h-3.5" />
              <span>Presensi Berdasarkan Sesi</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              Presensi Kehadiran Civitas Sekolah
            </h1>
            <p className="text-emerald-100/80 text-xs sm:text-sm mt-1 max-w-xl leading-relaxed">
              Pilih sesi presensi sesuai penugasan Anda untuk melakukan presensi masuk maupun pulang.
            </p>
          </div>

          {/* Tab Switcher: Presensi Aktif vs Riwayat */}
          <div className="flex flex-wrap items-center gap-1.5 bg-white/10 p-1.5 rounded-2xl border border-white/20 self-start md:self-auto">
            <button
              type="button"
              onClick={() => setActiveTab('presensi')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'presensi'
                  ? 'bg-emerald-500 text-white shadow-md'
                  : 'text-slate-200 hover:text-white'
              }`}
            >
              Kamera &amp; GPS
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('riwayat')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                activeTab === 'riwayat'
                  ? 'bg-emerald-500 text-white shadow-md'
                  : 'text-slate-200 hover:text-white'
              }`}
            >
              Cek Riwayat Presensi
            </button>
          </div>
        </div>

        {/* Rule Reminder */}
        <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between gap-2 text-xs text-emerald-200/90 flex-wrap">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              Identitas Login: <strong>{currentUser.name}</strong> ({currentUser.role.replace('_', ' ').toUpperCase()}) &bull; Sesi Dipilih:{' '}
              <strong className="text-white underline">{userSchedule?.sessionName || userSchedule?.name || 'Sesi 1'}</strong>
            </span>
          </div>
          <span className="text-[10px] text-emerald-300 font-mono bg-emerald-950/60 px-2 py-0.5 rounded-full border border-emerald-400/20">
            Realtime Cloud Multi-Device Aktif
          </span>
        </div>
      </div>

      {/* ============================================================== */}
      {/* VIEW 1: PRESENSI AKTIF (KAMERA, PILIHAN SESI 1, 2, 3 & GPS)    */}
      {/* ============================================================== */}
      {activeTab === 'presensi' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Kolom Kiri: Kamera Live Viewport (7 Kolom) */}
          <div className="lg:col-span-7 space-y-4">
            <div className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-xs space-y-4">
              
              {/* KARTU IDENTITAS PRESENSI MANDIRI PRIBADI */}
              <div className="p-3.5 bg-slate-900 text-white rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-md border border-slate-800">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-600 flex items-center justify-center font-black text-white text-base shadow-inner">
                    {currentUser.name.charAt(0)}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-extrabold text-sm">{currentUser.name}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-400/30">
                        {currentUser.role.replace('_', ' ').toUpperCase()}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-300 mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span>NIP: <span className="font-mono text-white font-bold">{currentUser.nip}</span></span>
                      <span className="text-slate-500">&bull;</span>
                      <span>Jabatan / Posisi: <span className="text-emerald-300 font-bold">{currentUser.position || 'Staff'}</span></span>
                    </div>
                  </div>
                </div>
                <div className="text-left sm:text-right pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-800">
                  <span className="text-[11px] font-extrabold text-emerald-400 flex items-center sm:justify-end gap-1">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Presensi Mandiri Pribadi</span>
                  </span>
                  <span className="text-[10px] text-slate-400 block mt-0.5">
                    Dilarang mewakili orang / sesi lain
                  </span>
                </div>
              </div>

              {/* PILIH SESI ANDA (TAMPILKAN PILIHAN SESI SAJA TANPA KETERANGAN WAKTU) */}
              <div className="p-4 bg-slate-50/90 rounded-2xl border border-slate-200 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-2 border-b border-slate-200">
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-emerald-600" />
                    <div>
                      <h3 className="font-extrabold text-xs sm:text-sm text-slate-900">
                        Pilih Sesi Anda
                      </h3>
                      <p className="text-[10px] text-slate-500">
                        Pilih sesi presensi yang Anda ikuti hari ini
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {(currentUser.role === 'kepala_sekolah' || currentUser.role === 'admin') && (
                      <button
                        type="button"
                        onClick={() => openQuickSessionEdit(userSchedule)}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 shadow-2xs transition-colors cursor-pointer"
                        title="Ubah pengaturan sesi ini"
                      >
                        <Sliders className="w-3 h-3" />
                        <span>Atur {userSchedule?.sessionName || 'Sesi'}</span>
                      </button>
                    )}
                    <span className="text-[10px] text-emerald-700 font-bold bg-emerald-100/80 px-2 py-0.5 rounded-full border border-emerald-200">
                      Sinkron Admin &amp; KS
                    </span>
                  </div>
                </div>

                {userAllowedSchedules.length === 0 ? (
                  <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>Belum ada sesi presensi yang diatur untuk akun Anda. Hubungi Admin atau Kepala Sekolah.</span>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {userAllowedSchedules.map((sch) => {
                      const todayIso = getLocalDateString(currentNow);
                      const recMasuk = userRecords.find(
                        (r) => r.date === todayIso && r.type === 'masuk' && r.sessionId === sch.id
                      );
                      const recPulang = userRecords.find(
                        (r) => r.date === todayIso && r.type === 'pulang' && r.sessionId === sch.id
                      );
                      const isSelected = userSchedule?.id === sch.id;

                      return (
                        <button
                          key={sch.id}
                          type="button"
                          onClick={() => handleSelectSession(sch)}
                          className={`p-3 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between ${
                            isSelected
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-md ring-2 ring-emerald-400/40'
                              : 'bg-white border-slate-200/90 text-slate-800 hover:bg-slate-100/90 shadow-2xs'
                          }`}
                        >
                          <div>
                            <div className={`flex items-center justify-between pb-1.5 mb-1 border-b ${isSelected ? 'border-white/20' : 'border-slate-100'}`}>
                              <span className="font-extrabold text-xs">
                                {sch.sessionName || sch.name}
                              </span>
                              {isSelected ? (
                                <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-white text-emerald-800">
                                  ✓ Dipilih
                                </span>
                              ) : (
                                <span className="text-[10px] text-slate-400 font-medium">
                                  Pilih
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Status Presensi Hari Ini (Tanpa Keterangan Waktu Sesi) */}
                          <div className={`mt-2 pt-1.5 border-t text-[10px] space-y-0.5 ${isSelected ? 'border-white/20 text-white' : 'border-slate-100 text-slate-600'}`}>
                            <div className="flex items-center justify-between">
                              <span>Masuk:</span>
                              {recMasuk ? (
                                <span className={`font-bold ${isSelected ? 'text-emerald-100' : 'text-emerald-700'}`}>
                                  Tercatat ✓
                                </span>
                              ) : (
                                <span className={isSelected ? 'text-emerald-200/70 italic' : 'text-slate-400 italic'}>Belum</span>
                              )}
                            </div>
                            <div className="flex items-center justify-between">
                              <span>Pulang:</span>
                              {recPulang ? (
                                <span className={`font-bold ${isSelected ? 'text-indigo-100' : 'text-indigo-700'}`}>
                                  Tercatat ✓
                                </span>
                              ) : (
                                <span className={isSelected ? 'text-emerald-200/70 italic' : 'text-slate-400 italic'}>Belum</span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>


              {/* Selector Masuk vs Pulang & Switch Kamera */}
              <div className="flex items-center justify-between">
                <div className="flex items-center bg-slate-100 p-1 rounded-2xl border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setAttendanceType('masuk')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      attendanceType === 'masuk'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Presensi Masuk ({userSchedule?.sessionName || 'Sesi'})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAttendanceType('pulang')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                      attendanceType === 'pulang'
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Presensi Pulang ({userSchedule?.sessionName || 'Sesi'})
                  </button>
                </div>

                <button
                  type="button"
                  onClick={toggleCameraFacing}
                  className="p-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                  title="Ganti Kamera Depan / Belakang"
                >
                  <SwitchCamera className="w-4 h-4 text-emerald-600" />
                  <span className="hidden sm:inline">Kamera {cameraFacing === 'user' ? 'Depan' : 'Belakang'}</span>
                </button>
              </div>

              {/* Real-time Schedule Window Status Pill */}
              {(() => {
                const schedStatus = getScheduleStatus();
                return (
                  <>
                    <div
                      className={`p-3 rounded-2xl border text-xs flex items-center justify-between transition-all ${
                        schedStatus.allowed
                          ? schedStatus.color === 'emerald'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                            : 'bg-amber-50 border-amber-200 text-amber-900'
                          : 'bg-rose-50 border-rose-200 text-rose-900'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold">
                        {schedStatus.allowed ? (
                          <Clock className={`w-4 h-4 ${schedStatus.color === 'emerald' ? 'text-emerald-600' : 'text-amber-600'}`} />
                        ) : (
                          <Lock className="w-4 h-4 text-rose-600" />
                        )}
                        <span>{schedStatus.badge}</span>
                      </div>
                      <span className="font-mono text-[11px] font-bold text-slate-700 bg-white/70 px-2 py-0.5 rounded-lg border border-slate-200/50">
                        {currentNow.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })} WIB
                      </span>
                    </div>

                    {!schedStatus.allowed && (
                      <div className="p-3 bg-rose-50/70 border border-rose-200 text-rose-900 rounded-xl text-xs flex items-start gap-2">
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <p className="font-bold text-[11px]">Waktu Presensi Sesi Terkunci:</p>
                          <p className="text-[11px] text-rose-800 leading-relaxed">{schedStatus.reason}</p>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {/* Viewport Kamera Video + Deteksi Wajah Langsung + Notifikasi Frame Wajah Tidak Sesuai */}
              {(() => {
                const isFrameMismatch =
                  Boolean(faceMismatchAlert) ||
                  liveDetection?.status === 'mismatch' ||
                  liveDetection?.status === 'multiple_faces' ||
                  liveDetection?.status === 'not_registered' ||
                  liveDetection?.status === 'legacy_unreadable' ||
                  liveDetection?.status === 'model_error';
                const isFrameMatch =
                  !faceMismatchAlert && liveDetection?.status === 'match' && Boolean(liveDetection.isMatch);

                return (
                  <>
                    <div
                      className={`relative aspect-4/3 bg-slate-950 rounded-2xl overflow-hidden border-3 flex items-center justify-center shadow-inner transition-all duration-200 ${
                        isFrameMismatch
                          ? 'border-rose-500 ring-4 ring-rose-500/35'
                          : isFrameMatch
                          ? 'border-emerald-500 ring-4 ring-emerald-500/25'
                          : 'border-slate-200'
                      }`}
                    >
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className={`w-full h-full object-cover ${cameraFacing === 'user' ? 'scale-x-[-1]' : ''}`}
                      />

                      {/* Bounding Box Otomatis 128-D */}
                      {isCameraActive && liveDetection?.box && (
                        <div
                          className={`absolute border-2 rounded-xl pointer-events-none transition-all duration-150 ${
                            isFrameMismatch
                              ? 'border-rose-500 shadow-[0_0_18px_rgba(244,63,94,0.8)]'
                              : isFrameMatch
                              ? 'border-emerald-400 shadow-[0_0_18px_rgba(16,185,129,0.65)]'
                              : 'border-amber-400 shadow-[0_0_12px_rgba(245,158,11,0.45)]'
                          }`}
                          style={{
                            left: `${liveDetection.box.x * 100}%`,
                            top: `${liveDetection.box.y * 100}%`,
                            width: `${liveDetection.box.width * 100}%`,
                            height: `${liveDetection.box.height * 100}%`,
                          }}
                        />
                      )}

                      {/* Target Face Guide Oval + Live Status */}
                      <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                        <div
                          className={`w-48 h-60 border-2 border-dashed rounded-full flex items-end justify-center pb-3 transition-colors ${
                            isFrameMismatch
                              ? 'border-rose-500 shadow-[0_0_28px_rgba(244,63,94,0.45)]'
                              : isFrameMatch
                              ? 'border-emerald-400 shadow-[0_0_24px_rgba(16,185,129,0.35)]'
                              : liveDetection?.faceDetected
                              ? 'border-amber-400 shadow-[0_0_20px_rgba(245,158,11,0.25)]'
                              : 'border-emerald-400/60 animate-pulse'
                          }`}
                        >
                          <span
                            className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full text-center max-w-[175px] leading-tight ${
                              isFrameMismatch
                                ? 'bg-rose-600 text-white shadow-md'
                                : isFrameMatch
                                ? 'bg-emerald-600/95 text-white'
                                : liveDetection?.faceDetected
                                ? 'bg-amber-600/90 text-white'
                                : 'bg-slate-900/80 text-emerald-300'
                            }`}
                          >
                            {faceMismatchAlert?.title || liveDetection?.statusText || 'Mendeteksi Wajah...'}
                          </span>
                        </div>
                      </div>

                      {/* Badge Mode Kamera & Status Deteksi Wajah */}
                      {isCameraActive && (
                        <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none z-10">
                          <span className="px-2 py-1 bg-slate-900/75 backdrop-blur-xs text-white rounded-lg text-[10px] font-semibold">
                            {cameraFacing === 'user' ? 'Kamera Depan' : 'Kamera Belakang'}
                          </span>
                          {(liveDetection || faceMismatchAlert) && (
                            <span
                              className={`px-2.5 py-1 rounded-lg text-[10px] font-extrabold backdrop-blur-xs ${
                                isFrameMismatch
                                  ? 'bg-rose-600 text-white shadow-md'
                                  : isFrameMatch
                                  ? 'bg-emerald-600/95 text-white'
                                  : liveDetection?.faceDetected
                                  ? 'bg-amber-500/95 text-slate-950'
                                  : 'bg-slate-900/75 text-slate-200'
                              }`}
                            >
                              {isFrameMismatch
                                ? faceMismatchAlert
                                  ? 'Wajah Tidak Sesuai ✕'
                                  : liveDetection?.status === 'multiple_faces'
                                  ? '>1 Wajah ✕'
                                  : liveDetection?.status === 'not_registered'
                                  ? 'Belum Terdaftar ✕'
                                  : liveDetection?.status === 'legacy_unreadable'
                                  ? 'Perlu Rekam Ulang'
                                  : liveDetection?.status === 'model_error'
                                  ? 'Error Model'
                                  : `Tidak Sesuai ${Math.round((liveDetection?.similarityScore || 0) * 100)}% ✕`
                                : isFrameMatch
                                ? `Cocok ${Math.round((liveDetection?.similarityScore || 0) * 100)}% ✓`
                                : liveDetection?.status === 'loading_model'
                                ? 'Memuat AI Wajah...'
                                : liveDetection?.status === 'legacy_photo_loading'
                                ? 'Memuat Referensi...'
                                : 'Pindai Wajah...'}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Notifikasi Frame Tegas Saat Wajah Tidak Sesuai Database */}
                      {isCameraActive && isFrameMismatch && (
                        <div className="absolute bottom-3 left-3 right-3 z-20 px-3.5 py-2.5 rounded-xl bg-rose-600/95 backdrop-blur-xs text-white border border-rose-300/70 shadow-xl flex items-start justify-between gap-2.5">
                          <div className="flex items-start gap-2 min-w-0">
                            <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-white" />
                            <div className="min-w-0">
                              <p className="text-[11px] font-extrabold leading-tight">
                                {faceMismatchAlert?.title || liveDetection?.statusText || 'Wajah Tidak Sesuai'}
                              </p>
                              <p className="text-[10px] text-rose-100 leading-snug mt-0.5">
                                {faceMismatchAlert?.detail ||
                                  liveDetection?.hintText ||
                                  'Wajah di depan kamera tidak sesuai dengan database.'}
                              </p>
                            </div>
                          </div>
                          {liveDetection?.status === 'model_error' ? (
                            <button
                              type="button"
                              onClick={() => {
                                ensureFaceModelsLoaded(true).then(() => setFaceRegistryVersion((v) => v + 1));
                              }}
                              className="px-2 py-1 rounded-lg bg-white text-rose-700 text-[10px] font-extrabold shrink-0 cursor-pointer"
                            >
                              Coba Ulang
                            </button>
                          ) : faceMismatchAlert ? (
                            <button
                              type="button"
                              onClick={() => setFaceMismatchAlert(null)}
                              className="p-0.5 rounded-md hover:bg-rose-500 text-rose-100 shrink-0 cursor-pointer"
                              title="Tutup peringatan"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          ) : null}
                        </div>
                      )}

                      {!isCameraActive && (
                        <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center text-slate-200 p-5 text-center z-10 gap-2.5">
                          {cameraError ? (
                            <>
                              <AlertCircle className="w-9 h-9 text-rose-400" />
                              <p className="text-xs leading-relaxed text-slate-200 max-w-xs">{cameraError}</p>
                              <button
                                type="button"
                                onClick={retryCamera}
                                className="mt-1 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>Coba Kamera Ulang</span>
                              </button>
                            </>
                          ) : (
                            <>
                              <Camera className="w-10 h-10 text-emerald-400 animate-pulse" />
                              <span className="text-xs font-semibold">
                                {isCameraStarting ? 'Menghubungkan Kamera...' : 'Menyiapkan Kamera...'}
                              </span>
                              <button
                                type="button"
                                onClick={retryCamera}
                                className="mt-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-bold cursor-pointer"
                              >
                                Buka Kamera Ulang
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Strip Status Deteksi Wajah Live + Toggle Auto-Presensi Cepat */}
                    {isCameraActive && (
                      <div
                        className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-2xl border text-xs transition-colors ${
                          isFrameMismatch
                            ? 'bg-rose-50 border-rose-200'
                            : isFrameMatch
                            ? 'bg-emerald-50 border-emerald-200'
                            : 'bg-slate-50 border-slate-200'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                              isFrameMismatch
                                ? 'bg-rose-500 animate-pulse'
                                : isFrameMatch
                                ? 'bg-emerald-500 animate-pulse'
                                : liveDetection?.faceDetected
                                ? 'bg-amber-500 animate-pulse'
                                : 'bg-slate-400'
                            }`}
                          />
                          <span
                            className={`text-[11px] font-semibold ${
                              isFrameMismatch
                                ? 'text-rose-900'
                                : isFrameMatch
                                ? 'text-emerald-900'
                                : 'text-slate-700'
                            }`}
                          >
                            {!isRegisteredActive
                              ? 'Data wajah Anda belum terdaftar. Hubungi Admin/Kepala Sekolah untuk perekaman wajah.'
                              : faceMismatchAlert?.detail ||
                                liveDetection?.hintText ||
                                'Kamera aktif mendeteksi wajah secara langsung...'}
                          </span>
                        </div>

                        <label className="flex items-center gap-2 shrink-0 cursor-pointer select-none bg-white px-2.5 py-1.5 rounded-xl border border-slate-200">
                          <input
                            type="checkbox"
                            checked={autoSubmitOnMatch}
                            onChange={(e) => setAutoSubmitOnMatch(e.target.checked)}
                            className="w-3.5 h-3.5 accent-emerald-600 cursor-pointer"
                          />
                          <span className="text-[11px] font-bold text-slate-700">Auto-Presensi Saat Cocok</span>
                        </label>
                      </div>
                    )}
                  </>
                );
              })()}

              {/* Primary Action Button */}
              {(() => {
                const schedStatus = getScheduleStatus();
                const isSessionConfirmed =
                  Boolean(userSchedule) &&
                  userAllowedSchedules.some((s) => s.id === userSchedule?.id) &&
                  (hasUserExplicitlySelectedSession || userAllowedSchedules.length <= 1);
                const isDisabled = isProcessing || !isCameraActive || !schedStatus.allowed || !isSessionConfirmed;

                return (
                  <button
                    type="button"
                    onClick={handleSubmitAttendance}
                    disabled={isDisabled}
                    className={`w-full py-3.5 px-4 rounded-2xl text-white font-extrabold text-sm shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed ${
                      isDisabled
                        ? 'bg-slate-400 text-slate-100 shadow-none opacity-80 cursor-not-allowed'
                        : attendanceType === 'masuk'
                        ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 shadow-emerald-600/30'
                        : 'bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 shadow-indigo-600/30'
                    }`}
                  >
                    {isProcessing ? (
                      <span>Memverifikasi Wajah &amp; GPS...</span>
                    ) : !isCameraActive ? (
                      <div className="flex items-center gap-2">
                        <Camera className="w-4 h-4 text-slate-200" />
                        <span>Menunggu Kamera Siap...</span>
                      </div>
                    ) : !isSessionConfirmed ? (
                      <div className="flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-amber-200" />
                        <span>Pilih Sesi Presensi Anda di Atas</span>
                      </div>
                    ) : !schedStatus.allowed ? (
                      <div className="flex items-center gap-2">
                        <Lock className="w-4 h-4 text-slate-200" />
                        <span>Presensi {attendanceType.toUpperCase()} Terkunci (Di Luar Jadwal {userSchedule?.sessionName || 'Sesi'})</span>
                      </div>
                    ) : (
                      <>
                        <Camera className="w-5 h-5" />
                        <span>
                          Lakukan Presensi {attendanceType.toUpperCase()} ({userSchedule?.sessionName || 'Sesi'}) Sekarang
                        </span>
                      </>
                    )}
                  </button>
                );
              })()}
            </div>
          </div>

          {/* Kolom Kanan: Status Validasi GPS & Jadwal Sesi (5 Kolom) */}
          <div className="lg:col-span-5 space-y-4">
            {/* Result Message Box */}
            {resultMessage && (
              <div
                className={`p-5 rounded-3xl border shadow-sm space-y-2 ${
                  resultMessage.type === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                    : 'bg-rose-50 border-rose-200 text-rose-950'
                }`}
              >
                <div className="flex items-center gap-2 font-extrabold text-sm">
                  {resultMessage.type === 'success' ? (
                    <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0" />
                  ) : (
                    <XCircle className="w-5 h-5 text-rose-600 shrink-0" />
                  )}
                  <span>{resultMessage.title}</span>
                </div>
                <p className="text-xs leading-relaxed font-medium">{resultMessage.description}</p>
                {resultMessage.details && (
                  <p className="text-[11px] opacity-80 pt-1 border-t border-rose-200/60">
                    {resultMessage.details}
                  </p>
                )}
              </div>
            )}

            {/* GPS Geofence Status Card */}
            <div className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
                  <MapPin className="w-4 h-4 text-emerald-600" />
                  <span>Validasi Lokasi GPS</span>
                </div>
                <button
                  type="button"
                  onClick={detectDeviceLocation}
                  disabled={isLocating}
                  className="text-xs text-emerald-600 hover:text-emerald-700 font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isLocating ? 'animate-spin' : ''}`} />
                  <span>Refresh GPS</span>
                </button>
              </div>

              {activeLocation ? (
                <div className="space-y-2 text-xs">
                  <div className="font-bold text-slate-900">{activeLocation.name}</div>
                  <div className="text-[11px] text-slate-500">{activeLocation.address}</div>

                  <div className="grid grid-cols-2 gap-2 pt-2">
                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <span className="text-[10px] text-slate-400 block font-bold uppercase">
                        Jarak Anda
                      </span>
                      <span className="font-extrabold font-mono text-slate-800 text-sm">
                        {gpsDistance !== null ? `${gpsDistance} meter` : 'Mendeteksi...'}
                      </span>
                    </div>

                    <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                      <span className="text-[10px] text-slate-400 block font-bold uppercase">
                        Batas Radius
                      </span>
                      <span className="font-extrabold font-mono text-emerald-700 text-sm">
                        {activeLocation.radiusMeters} meter
                      </span>
                    </div>
                  </div>

                  {/* Status Badge */}
                  <div
                    className={`p-2.5 rounded-xl border text-center font-bold text-xs flex items-center justify-center gap-1.5 ${
                      isInsideRadius
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-rose-50 border-rose-200 text-rose-800'
                    }`}
                  >
                    {isInsideRadius ? (
                      <>
                        <CheckCircle className="w-4 h-4 text-emerald-600" />
                        <span>Di Dalam Radius (Lokasi Sah)</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="w-4 h-4 text-rose-600" />
                        <span>Di Luar Radius Presensi</span>
                      </>
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-400">Belum ada titik presensi sekolah yang aktif.</div>
              )}
            </div>

            {/* Sesi Terpilih Card (Hanya Tampilkan Pilihan Sesi Saja) */}
            <div className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-xs space-y-3">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-700">
                  <Clock className="w-4 h-4 text-emerald-600" />
                  <span>Sesi Dipilih</span>
                </div>
                {userSchedule && (
                  <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                    {userSchedule.sessionName || userSchedule.name}
                  </span>
                )}
              </div>

              {userSchedule ? (
                <div className="space-y-3 text-xs">
                  <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-100 text-xs space-y-1">
                    <div className="font-bold text-emerald-900 flex items-center justify-between">
                      <span>{userSchedule.sessionName || userSchedule.name}</span>
                      <span className="font-bold text-emerald-700 bg-white px-2 py-0.5 rounded-md border border-emerald-200 text-[10px]">
                        ✓ Aktif Digunakan
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      Sesi ini dipilih untuk presensi Anda hari ini. Gunakan tombol <strong>Masuk</strong> atau <strong>Pulang</strong> lalu verifikasi melalui kamera dan titik lokasi sekolah.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-slate-400">Sesi belum dipilih.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* VIEW 1B: REKAM WAJAH MANDIRI (DENGAN IZIN ADMIN -> DRIVE RAPI) */}
      {/* ============================================================== */}
      {activeTab === 'rekam_wajah' && (
        <SelfFaceEnrollment
          currentUser={currentUser}
          onEnrolled={() => {
            setFaceRegistryVersion((v) => v + 1);
            loadData();
          }}
        />
      )}

      {/* ============================================================== */}
      {/* VIEW 2: CEK RIWAYAT PRESENSI HARIAN (HARI INI / HARI SEBELUMNYA) */}
      {/* ============================================================== */}
      {activeTab === 'riwayat' && (
        <div className="bg-white rounded-3xl border border-slate-200/80 shadow-xs p-6 space-y-5">
          {/* Header Riwayat & Filter */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <History className="w-5 h-5 text-emerald-600" />
                <span>Riwayat Presensi Mandiri &amp; Harian Civitas</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Periksa catatan presensi harian per sesi, baik hari ini maupun hari-hari sebelumnya secara lengkap.
              </p>
            </div>

            {/* Jika Admin atau Kepala Sekolah, tampilkan toggle: Saya vs Karyawan/Tim */}
            {(currentUser.role === 'admin' || currentUser.role === 'kepala_sekolah') && (
              <div className="flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 self-start md:self-auto">
                <button
                  type="button"
                  onClick={() => setHistoryScope('self')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                    historyScope === 'self'
                      ? 'bg-white text-emerald-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>Presensi Saya</span>
                </button>
                <button
                  type="button"
                  onClick={() => setHistoryScope('team')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1 cursor-pointer ${
                    historyScope === 'team'
                      ? 'bg-white text-emerald-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Cek Presensi Karyawan &amp; Rekan</span>
                </button>
              </div>
            )}
          </div>

          {/* Filter Toolbar: Pilihan Tanggal (Hari ini, Kemarin, Hari Sebelumnya, Date Picker) & Pegawai */}
          <div className="p-4 bg-slate-50/80 rounded-2xl border border-slate-200/80 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider flex items-center gap-1">
                <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                <span>Filter Tanggal:</span>
              </span>

              <button
                type="button"
                onClick={() => {
                  setDateFilterPreset('today');
                  setCustomDate(getLocalDateString(currentNow));
                }}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  dateFilterPreset === 'today'
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                Hari Ini
              </button>

              <button
                type="button"
                onClick={() => {
                  setDateFilterPreset('yesterday');
                  const d = new Date(currentNow);
                  d.setDate(d.getDate() - 1);
                  setCustomDate(getLocalDateString(d));
                }}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  dateFilterPreset === 'yesterday'
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                Kemarin
              </button>

              <button
                type="button"
                onClick={() => {
                  setDateFilterPreset('all');
                  setCustomDate('');
                }}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  dateFilterPreset === 'all'
                    ? 'bg-emerald-600 text-white shadow-2xs'
                    : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                Semua Hari
              </button>

              {/* Date Input untuk pilih tanggal hari sebelumnya secara bebas */}
              <div className="flex items-center gap-1 ml-1">
                <input
                  type="date"
                  value={customDate}
                  onChange={(e) => {
                    setCustomDate(e.target.value);
                    setDateFilterPreset('custom');
                  }}
                  className="px-2.5 py-1 rounded-xl border border-slate-300 text-xs font-medium bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none cursor-pointer"
                  title="Pilih tanggal hari sebelumnya"
                />
              </div>
            </div>

            {/* Filter Karyawan (jika mode team) */}
            {historyScope === 'team' && (currentUser.role === 'admin' || currentUser.role === 'kepala_sekolah') && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                  Pegawai:
                </span>
                <select
                  value={selectedStaffId}
                  onChange={(e) => setSelectedStaffId(e.target.value)}
                  className="px-3 py-1 rounded-xl border border-slate-300 text-xs font-medium bg-white focus:ring-2 focus:ring-emerald-500 focus:outline-none"
                >
                  <option value="all">Semua Pegawai ({allUsers.length})</option>
                  {allUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.role})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* List Riwayat Berpasangan (Masuk & Pulang) Per Sesi */}
          {filteredHistoryRecords.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-xs">
              Tidak ada catatan presensi pada tanggal yang dipilih.
            </div>
          ) : (
            <div className="space-y-4">
              {groupAttendanceByDateAndUser(filteredHistoryRecords).map((pair) => {
                const hasMasuk = Boolean(pair.masukRecord);
                const hasPulang = Boolean(pair.pulangRecord);
                const sessionLabel = pair.masukRecord?.sessionName || pair.pulangRecord?.sessionName;

                return (
                  <div
                    key={`${pair.date}_${pair.userId}_${pair.masukRecord?.id || ''}_${pair.pulangRecord?.id || ''}`}
                    className="p-4 rounded-2xl border border-slate-200/80 bg-slate-50/50 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-2 border-b border-slate-200/60 gap-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-slate-900 text-xs">{pair.date}</span>
                        {pair.date === getLocalDateString(currentNow) && (
                          <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-emerald-100 text-emerald-800">
                            Hari Ini
                          </span>
                        )}
                        <span className="text-slate-400 text-xs">&bull;</span>
                        <span className="text-xs font-bold text-slate-800">{pair.userName}</span>
                        <span className="text-[10px] text-slate-500 font-mono">({pair.nip})</span>
                        {sessionLabel && (
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-100 text-sky-800 border border-sky-200">
                            {sessionLabel}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-bold text-slate-600 bg-white px-2 py-0.5 rounded-md border border-slate-200 w-fit">
                        {hasMasuk && hasPulang
                          ? 'Selesai (Masuk & Pulang)'
                          : hasMasuk
                          ? 'Belum Absen Pulang'
                          : 'Belum Presensi'}
                      </span>
                    </div>

                    {/* DUA KOLOM BERDAMPINGAN: ABSEN MASUK & ABSEN PULANG */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {/* Absen Masuk */}
                      <div
                        className={`p-3 rounded-xl border text-xs ${
                          hasMasuk
                            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                            : 'bg-white border-dashed border-slate-200 text-slate-400'
                        }`}
                      >
                        <div className="flex items-center justify-between font-bold text-[11px] mb-2">
                          <span className="flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-emerald-500" />
                            Absen Masuk {sessionLabel ? `(${sessionLabel})` : ''}
                          </span>
                          {hasMasuk && (
                            <span
                              className={`text-[9px] px-1.5 py-0.2 rounded font-semibold ${
                                pair.masukRecord?.status === 'tepat_waktu'
                                  ? 'bg-emerald-200 text-emerald-900'
                                  : 'bg-amber-200 text-amber-900'
                              }`}
                            >
                              {pair.masukRecord?.status === 'tepat_waktu' ? 'Tepat Waktu' : 'Terlambat'}
                            </span>
                          )}
                        </div>

                        {hasMasuk && pair.masukRecord ? (
                          <div className="flex items-start gap-2.5">
                            {pair.masukRecord.photoRef ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewPhoto({
                                    url: pair.masukRecord!.photoRef || '',
                                    title: `Foto Absen Masuk - ${pair.userName} (${pair.date})`,
                                  })
                                }
                                className="shrink-0 group relative cursor-pointer"
                                title="Klik untuk perbesar"
                              >
                                <img
                                  src={pair.masukRecord.photoRef}
                                  alt="Foto Masuk"
                                  className="w-12 h-12 rounded-xl object-cover border border-emerald-300 group-hover:opacity-85"
                                />
                              </button>
                            ) : (
                              <div className="w-12 h-12 rounded-xl border border-emerald-200 bg-emerald-100/70 flex items-center justify-center shrink-0 text-emerald-700">
                                <Camera className="w-5 h-5" />
                              </div>
                            )}
                            <div className="text-[11px] space-y-0.5">
                              <div className="font-bold font-mono">
                                {new Date(pair.masukRecord.timestamp).toLocaleTimeString('id-ID', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  hour12: false,
                                })}{' '}
                                WIB
                              </div>
                              <div className="text-slate-600 text-[10px]">
                                Lokasi: <strong>{pair.masukRecord.locationName || activeLocation?.name || 'Lokasi Sekolah'}</strong> ({pair.masukRecord.distanceFromLocationMeters ?? 0}m)
                              </div>
                              <div className="text-slate-600 text-[10px]">
                                Scan Wajah: <strong className="text-emerald-700">{Math.round((Number(pair.masukRecord.faceSimilarityScore ?? 0) <= 1 ? Number(pair.masukRecord.faceSimilarityScore ?? 0) * 100 : Number(pair.masukRecord.faceSimilarityScore ?? 0)))}%</strong>{' '}
                                ({pair.masukRecord.isFaceValid !== false ? 'Cocok ✓' : 'Tidak Cocok'})
                              </div>
                              {pair.masukRecord.sessionName && (
                                <div className="text-[10px] text-emerald-700 font-semibold">
                                  {pair.masukRecord.sessionName}
                                </div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="py-2 text-center text-[11px] text-slate-400">
                            Belum absen masuk untuk sesi ini
                          </div>
                        )}
                      </div>

                      {/* Absen Pulang */}
                      <div
                        className={`p-3 rounded-xl border text-xs ${
                          hasPulang
                            ? 'bg-indigo-50/70 border-indigo-200 text-indigo-950'
                            : 'bg-white border-dashed border-slate-200 text-slate-400'
                        }`}
                      >
                        <div className="flex items-center justify-between font-bold text-[11px] mb-2">
                          <span className="flex items-center gap-1.5">
                            <span className={`w-2 h-2 rounded-full ${hasPulang ? 'bg-indigo-600' : 'bg-slate-300'}`} />
                            Absen Pulang {sessionLabel ? `(${sessionLabel})` : ''}
                          </span>
                          {hasPulang && (
                            <span className="text-[9px] px-1.5 py-0.2 rounded font-semibold bg-indigo-200 text-indigo-900">
                              Pulang Sah
                            </span>
                          )}
                        </div>

                        {hasPulang && pair.pulangRecord ? (
                          <div className="flex items-start gap-2.5">
                            {pair.pulangRecord.photoRef ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewPhoto({
                                    url: pair.pulangRecord!.photoRef || '',
                                    title: `Foto Absen Pulang - ${pair.userName} (${pair.date})`,
                                  })
                                }
                                className="shrink-0 group relative cursor-pointer"
                                title="Klik untuk perbesar"
                              >
                                <img
                                  src={pair.pulangRecord.photoRef}
                                  alt="Foto Pulang"
                                  className="w-12 h-12 rounded-xl object-cover border border-indigo-300 group-hover:opacity-85"
                                />
                              </button>
                            ) : (
                              <div className="w-12 h-12 rounded-xl border border-indigo-200 bg-indigo-100/70 flex items-center justify-center shrink-0 text-indigo-700">
                                <Camera className="w-5 h-5" />
                              </div>
                            )}
                            <div className="text-[11px] space-y-0.5">
                              <div className="font-bold font-mono">
                                {new Date(pair.pulangRecord.timestamp).toLocaleTimeString('id-ID', {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  hour12: false,
                                })}{' '}
                                WIB
                              </div>
                              <div className="text-slate-600 text-[10px]">
                                Lokasi: <strong>{pair.pulangRecord.locationName || activeLocation?.name || 'Lokasi Sekolah'}</strong> ({pair.pulangRecord.distanceFromLocationMeters ?? 0}m)
                              </div>
                              <div className="text-slate-600 text-[10px]">
                                Scan Wajah: <strong className="text-indigo-700">{Math.round((Number(pair.pulangRecord.faceSimilarityScore ?? 0) <= 1 ? Number(pair.pulangRecord.faceSimilarityScore ?? 0) * 100 : Number(pair.pulangRecord.faceSimilarityScore ?? 0)))}%</strong>{' '}
                                ({pair.pulangRecord.isFaceValid !== false ? 'Cocok ✓' : 'Tidak Cocok'})
                              </div>
                              {pair.pulangRecord.sessionName && (
                                <div className="text-[10px] text-indigo-700 font-semibold">
                                  {pair.pulangRecord.sessionName}
                                </div>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="py-2 text-center text-[11px] text-slate-400">
                            Belum absen pulang untuk sesi ini
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Modal Preview Foto Wajah */}
      {previewPhoto && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-sm w-full overflow-hidden shadow-2xl border border-slate-100">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-xs">{previewPhoto.title}</h3>
              <button
                type="button"
                onClick={() => setPreviewPhoto(null)}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-slate-950 flex justify-center">
              <img
                src={previewPhoto.url}
                alt="Foto Bukti"
                className="max-h-72 rounded-2xl object-contain border border-slate-700"
              />
            </div>
            <div className="p-3 bg-slate-50 text-right">
              <button
                type="button"
                onClick={() => setPreviewPhoto(null)}
                className="px-3 py-1.5 bg-slate-900 text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Quick Edit Jam Sesi (Khusus Kepala Sekolah & Admin) */}
      {isQuickSessionEditOpen && userSchedule && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full overflow-hidden shadow-2xl border border-slate-200">
            <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2">
                <Clock className="w-5 h-5 text-emerald-600" />
                <div>
                  <h3 className="font-extrabold text-slate-900 text-sm">
                    Atur Jam {userSchedule.sessionName || userSchedule.name}
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Perubahan langsung aktif dan sinkron ke seluruh HP karyawan
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsQuickSessionEditOpen(false)}
                className="p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveQuickSessionTimes} className="p-5 space-y-4">
              {/* Aturan Masuk */}
              <div className="p-3.5 bg-emerald-50 rounded-2xl border border-emerald-200/80 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-emerald-950 uppercase tracking-wide">
                      1. Jam Presensi Masuk
                    </span>
                    <span className="text-[10px] bg-emerald-100 text-emerald-800 font-bold px-1.5 py-0.5 rounded">
                      24 Jam
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const now = new Date();
                      const cur = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
                      setQuickCheckInStart(cur);
                      const later = new Date(now.getTime() + 60 * 60000);
                      const latStr = `${String(later.getHours()).padStart(2, '0')}:${String(later.getMinutes()).padStart(2, '0')}`;
                      setQuickCheckInDeadline(latStr);
                    }}
                    className="text-[10px] font-bold text-emerald-700 bg-emerald-200/60 hover:bg-emerald-200 px-2 py-0.5 rounded cursor-pointer"
                  >
                    ⚡ Jam Sekarang
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 block mb-1">
                      Jam Mulai Masuk (Dibuka):
                    </label>
                    <TimeInput24
                      value={quickCheckInStart}
                      onChange={setQuickCheckInStart}
                    />
                    <span className="text-[9px] text-slate-400 block mt-0.5">Tombol masuk dibuka (00:00 - 23:59)</span>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-emerald-900 block mb-1">
                      Batas Tepat Waktu:
                    </label>
                    <TimeInput24
                      value={quickCheckInDeadline}
                      onChange={setQuickCheckInDeadline}
                      className="border-emerald-300 text-emerald-800"
                    />
                    <span className="text-[9px] text-emerald-600 block mt-0.5">Batas keterlambatan (00:00 - 23:59)</span>
                  </div>
                </div>
              </div>

              {/* Aturan Pulang */}
              <div className="p-3.5 bg-indigo-50 rounded-2xl border border-indigo-200/80 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold text-indigo-950 uppercase tracking-wide">
                      2. Jam Presensi Pulang
                    </span>
                    <span className="text-[10px] bg-indigo-100 text-indigo-800 font-bold px-1.5 py-0.5 rounded">
                      24 Jam
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const now = new Date();
                      const cur = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
                      setQuickCheckOutStart(cur);
                      const later = new Date(now.getTime() + 120 * 60000);
                      const latStr = `${String(later.getHours()).padStart(2, '0')}:${String(later.getMinutes()).padStart(2, '0')}`;
                      setQuickCheckOutEnd(latStr);
                    }}
                    className="text-[10px] font-bold text-indigo-700 bg-indigo-200/60 hover:bg-indigo-200 px-2 py-0.5 rounded cursor-pointer"
                  >
                    ⚡ Jam Sekarang
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 block mb-1">
                      Jam Mulai Pulang (Dibuka):
                    </label>
                    <TimeInput24
                      value={quickCheckOutStart}
                      onChange={setQuickCheckOutStart}
                      className="border-indigo-300 text-indigo-800"
                    />
                    <span className="text-[9px] text-slate-400 block mt-0.5">Tombol pulang dibuka (00:00 - 23:59)</span>
                  </div>
                  <div>
                    <label className="text-[10px] font-bold text-slate-600 block mb-1">
                      Batas Akhir Pulang:
                    </label>
                    <TimeInput24
                      value={quickCheckOutEnd}
                      onChange={setQuickCheckOutEnd}
                    />
                    <span className="text-[9px] text-slate-400 block mt-0.5">Penutupan presensi pulang</span>
                  </div>
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsQuickSessionEditOpen(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSavingQuickSession}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs cursor-pointer disabled:opacity-50 flex items-center gap-1.5 transition-colors"
                >
                  <Save className="w-4 h-4" />
                  <span>{isSavingQuickSession ? 'Menyimpan...' : 'Simpan Jam Sesi'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
