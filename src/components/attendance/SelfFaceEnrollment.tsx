/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  ScanFace,
  Camera,
  CheckCircle,
  XCircle,
  AlertCircle,
  Clock,
  Lock,
  Send,
  RefreshCw,
  SwitchCamera,
  ShieldCheck,
  FolderCheck,
} from 'lucide-react';
import { User, FaceRegistryItem } from '../../types';
import {
  getFaceRegistryRecordByUserId,
  requestFaceRegistration,
  registerOwnFaceWithPermission,
} from '../../services/storage';
import {
  analyzeFaceFromCanvas,
  detectFaceLiveFromVideo,
  ensureFaceModelsLoaded,
  isBiometricEmbedding,
  FaceAnalysisResult,
  LiveFaceDetectionResult,
} from '../../services/faceService';
import {
  acquireCameraStream,
  attachStreamToVideo,
  captureVideoFrameToCanvas,
  formatCameraError,
  stopCameraStream,
} from '../../services/cameraService';
import { fetchFacePhotoUrl } from '../../services/appsScriptSync';

interface SelfFaceEnrollmentProps {
  currentUser: User;
  onEnrolled?: () => void;
}

const MIN_ENROLL_QUALITY = 55;

function buildCleanDriveFilename(name: string, nip: string): string {
  const safeName =
    String(name || '')
      .replace(/[^a-zA-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48) || 'Pegawai';
  const safeNip = String(nip || '')
    .replace(/[^a-zA-Z0-9-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return `WAJAH_${safeName}${safeNip ? `_NIP_${safeNip}` : ''}.jpg`;
}

export const SelfFaceEnrollment: React.FC<SelfFaceEnrollmentProps> = ({
  currentUser,
  onEnrolled,
}) => {
  const [faceRecord, setFaceRecord] = useState<FaceRegistryItem | undefined>(() =>
    getFaceRegistryRecordByUserId(currentUser.id)
  );
  const [previewPhotoUrl, setPreviewPhotoUrl] = useState<string | null>(null);
  const [requestNote, setRequestNote] = useState('');
  const [isSendingRequest, setIsSendingRequest] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Camera & Biometric Capture State
  const [cameraFacing, setCameraFacing] = useState<'user' | 'environment'>('user');
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isCameraStarting, setIsCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraRetryTick, setCameraRetryTick] = useState(0);
  const [modelReady, setModelReady] = useState(false);
  const [modelError, setModelError] = useState(false);
  const [liveDetection, setLiveDetection] = useState<LiveFaceDetectionResult | null>(null);
  const [analysisResult, setAnalysisResult] = useState<FaceAnalysisResult | null>(null);
  const [isCapturing, setIsCapturing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cameraRequestIdRef = useRef<number>(0);

  const isApproved = faceRecord?.requestStatus === 'disetujui';
  const isPending = faceRecord?.requestStatus === 'menunggu';
  const isRejected = faceRecord?.requestStatus === 'ditolak';
  const hasActiveFace =
    Boolean(faceRecord?.isActive) &&
    Array.isArray(faceRecord?.faceEmbedding) &&
    (faceRecord?.faceEmbedding.length || 0) > 0;
  const is128D = isBiometricEmbedding(faceRecord?.faceEmbedding);
  const driveFilename = buildCleanDriveFilename(currentUser.name, currentUser.nip);

  const refreshRecord = () => {
    setFaceRecord(getFaceRegistryRecordByUserId(currentUser.id));
  };

  useEffect(() => {
    refreshRecord();
    const handleSync = () => refreshRecord();
    window.addEventListener('kitarajin_cloud_sync', handleSync);
    window.addEventListener('storage', handleSync);
    return () => {
      window.removeEventListener('kitarajin_cloud_sync', handleSync);
      window.removeEventListener('storage', handleSync);
    };
  }, [currentUser.id]);

  // Resolusi foto terdaftar dari localStorage atau Google Drive
  useEffect(() => {
    let active = true;
    if (faceRecord?.registeredPhotoRef) {
      setPreviewPhotoUrl(faceRecord.registeredPhotoRef);
      return;
    }
    if (!faceRecord?.registeredPhotoFileId) {
      setPreviewPhotoUrl(null);
      return;
    }
    fetchFacePhotoUrl(faceRecord.registeredPhotoFileId).then((url) => {
      if (active) setPreviewPhotoUrl(url);
    });
    return () => {
      active = false;
    };
  }, [faceRecord?.registeredPhotoRef, faceRecord?.registeredPhotoFileId]);

  // Kelola model & kamera saat izin telah disetujui Admin
  useEffect(() => {
    if (!isApproved || analysisResult) {
      if (!isApproved) {
        cameraRequestIdRef.current++;
        stopCameraStream(streamRef.current, videoRef.current);
        streamRef.current = null;
        setIsCameraActive(false);
      }
      return;
    }

    let cancelled = false;
    const reqId = ++cameraRequestIdRef.current;

    ensureFaceModelsLoaded().then((ok) => {
      if (!cancelled) {
        setModelReady(ok);
        setModelError(!ok);
      }
    });

    const bootCamera = async () => {
      setCameraError(null);
      setIsCameraActive(false);
      setIsCameraStarting(true);
      setLiveDetection(null);

      try {
        let activeStream = streamRef.current;
        const hasLiveTrack = Boolean(
          activeStream && activeStream.getVideoTracks().some((t) => t.readyState === 'live')
        );
        if (!hasLiveTrack) {
          stopCameraStream(activeStream, videoRef.current);
          streamRef.current = null;
          const res = await acquireCameraStream(cameraFacing);
          if (cancelled || reqId !== cameraRequestIdRef.current) {
            stopCameraStream(res.stream);
            return;
          }
          activeStream = res.stream;
          streamRef.current = activeStream;
        }
        if (videoRef.current && activeStream) {
          const ready = await attachStreamToVideo(videoRef.current, activeStream);
          if (!cancelled && reqId === cameraRequestIdRef.current) {
            setIsCameraActive(ready);
            if (!ready) {
              setCameraError('Stream kamera aktif namun frame belum muncul. Klik Coba Kamera Ulang.');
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
    };
  }, [isApproved, cameraFacing, analysisResult, cameraRetryTick, currentUser.id]);

  // Lepaskan stream kamera saat komponen ditutup
  useEffect(() => {
    return () => {
      cameraRequestIdRef.current++;
      stopCameraStream(streamRef.current, videoRef.current);
      streamRef.current = null;
    };
  }, []);

  // Deteksi wajah live 128-D saat kamera aktif
  useEffect(() => {
    if (!isApproved || !isCameraActive || analysisResult) return;
    let cancelled = false;
    let isScanning = false;

    const runScan = async () => {
      if (cancelled || isScanning || !videoRef.current) return;
      isScanning = true;
      try {
        const res = await detectFaceLiveFromVideo(videoRef.current, {
          mirrorHorizontal: cameraFacing === 'user',
          requireRegistration: false,
        });
        if (!cancelled && res) {
          setLiveDetection(res);
          if (res.status === 'model_error') {
            setModelError(true);
            setModelReady(false);
          } else if (res.status !== 'loading_model') {
            setModelReady(true);
            setModelError(false);
          }
        }
      } finally {
        isScanning = false;
      }
    };

    runScan();
    const timer = setInterval(runScan, 380);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isApproved, isCameraActive, analysisResult, cameraFacing]);

  const handleRequestPermission = (e: React.FormEvent) => {
    e.preventDefault();
    setIsSendingRequest(true);
    setFeedback(null);
    const res = requestFaceRegistration(currentUser, requestNote);
    setIsSendingRequest(false);
    if (res.success) {
      setRequestNote('');
      setFaceRecord(res.item);
      setFeedback({ type: 'success', message: res.message });
    } else {
      setFeedback({ type: 'error', message: res.message });
    }
  };

  const handleSwitchCamera = () => {
    cameraRequestIdRef.current++;
    stopCameraStream(streamRef.current, videoRef.current);
    streamRef.current = null;
    setIsCameraActive(false);
    setCameraFacing((prev) => (prev === 'user' ? 'environment' : 'user'));
  };

  const handleRetryCamera = () => {
    cameraRequestIdRef.current++;
    stopCameraStream(streamRef.current, videoRef.current);
    streamRef.current = null;
    setIsCameraActive(false);
    setCameraError(null);
    setCameraRetryTick((t) => t + 1);
  };

  const handleCapture = async () => {
    if (!videoRef.current) return;
    setIsCapturing(true);
    setFeedback(null);
    try {
      const canvas = captureVideoFrameToCanvas(videoRef.current, cameraFacing === 'user');
      if (!canvas) {
        setCameraError('Kamera belum siap menampilkan gambar. Tunggu sebentar lalu coba lagi.');
        return;
      }
      const res = await analyzeFaceFromCanvas(canvas);
      setAnalysisResult(res);
    } finally {
      setIsCapturing(false);
    }
  };

  const handleSaveEnrollment = async () => {
    if (!analysisResult || !analysisResult.hasFace || !isBiometricEmbedding(analysisResult.embedding)) {
      return;
    }
    if (analysisResult.qualityScore < MIN_ENROLL_QUALITY) {
      setFeedback({
        type: 'error',
        message: `Kualitas foto (${analysisResult.qualityScore}%) masih terlalu rendah. Ambil ulang di tempat lebih terang agar minimal ${MIN_ENROLL_QUALITY}%.`,
      });
      return;
    }

    setIsSaving(true);
    setFeedback(null);
    try {
      const res = await registerOwnFaceWithPermission(currentUser, {
        faceEmbedding: analysisResult.embedding,
        registeredPhotoRef: analysisResult.photoDataUrl,
        drivePhotoDataUrl: analysisResult.drivePhotoDataUrl,
        cameraUsed: cameraFacing,
        qualityScore: analysisResult.qualityScore,
      });

      if (res.success) {
        stopCameraStream(streamRef.current, videoRef.current);
        streamRef.current = null;
        setIsCameraActive(false);
        setAnalysisResult(null);
        setFaceRecord(res.item);
        setFeedback({ type: 'success', message: 'Tersimpan' });
        onEnrolled?.();
      } else {
        setFeedback({ type: 'error', message: res.message });
      }
    } finally {
      setIsSaving(false);
    }
  };

  const isQualityOkForSave =
    Boolean(analysisResult?.hasFace) &&
    isBiometricEmbedding(analysisResult?.embedding) &&
    (analysisResult?.qualityScore || 0) >= MIN_ENROLL_QUALITY;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Kolom Kiri: Status Wajah & Pengajuan Izin / Kamera Rekam Wajah */}
      <div className="lg:col-span-7 space-y-4">
        <div className="bg-white rounded-3xl border border-slate-200/80 p-5 sm:p-6 shadow-xs space-y-5">
          {/* Header Kartu */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-purple-100 text-purple-700 flex items-center justify-center shrink-0">
                <ScanFace className="w-6 h-6" />
              </div>
              <div>
                <h2 className="font-extrabold text-slate-900 text-base">Rekam Wajah Mandiri</h2>
                <p className="text-xs text-slate-500">
                  Minta izin ke Admin terlebih dahulu sebelum merekam wajah berkualitas tinggi ke Drive
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={refreshRecord}
              className="self-start sm:self-auto px-3 py-1.5 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-50 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Cek Status</span>
            </button>
          </div>

          {/* Feedback Message */}
          {feedback && (
            <div
              className={`p-3.5 rounded-2xl border flex items-center justify-between gap-2 text-xs font-semibold ${
                feedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              <div className="flex items-center gap-2">
                {feedback.type === 'success' ? (
                  <CheckCircle className="w-4 h-4 text-emerald-600 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                )}
                <span>{feedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setFeedback(null)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <XCircle className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* STATE 1: DISETUJUI ADMIN -> KAMERA REKAM WAJAH TERBUKA */}
          {isApproved && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-start gap-2.5 text-xs">
                <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-extrabold">
                    Izin Rekam Wajah Disetujui{faceRecord?.approvedBy ? ` oleh ${faceRecord.approvedBy}` : ''}
                  </p>
                  <p className="text-[11px] text-emerald-800 mt-0.5 leading-relaxed">
                    {faceRecord?.reviewNote ||
                      'Silakan posisikan wajah menghadap lurus di tempat terang untuk perekaman kualitas tinggi.'}
                  </p>
                </div>
              </div>

              {/* Viewport Kamera */}
              <div
                className={`relative aspect-4/3 bg-slate-950 rounded-2xl overflow-hidden border-3 flex items-center justify-center shadow-inner transition-colors ${
                  !analysisResult && (liveDetection?.multipleFaces || liveDetection?.status === 'model_error')
                    ? 'border-rose-500 ring-4 ring-rose-500/30'
                    : !analysisResult &&
                      liveDetection?.status === 'detected' &&
                      liveDetection.qualityScore >= MIN_ENROLL_QUALITY
                    ? 'border-emerald-500 ring-4 ring-emerald-500/20'
                    : 'border-purple-500/40'
                }`}
              >
                {analysisResult ? (
                  <img
                    src={analysisResult.photoDataUrl}
                    alt="Pratinjau foto wajah"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className={`w-full h-full object-cover ${cameraFacing === 'user' ? 'scale-x-[-1]' : ''}`}
                  />
                )}

                {!analysisResult && liveDetection?.box && (
                  <div
                    className={`absolute border-2 rounded-xl pointer-events-none transition-all duration-150 ${
                      liveDetection.multipleFaces
                        ? 'border-rose-500 shadow-[0_0_16px_rgba(244,63,94,0.65)]'
                        : liveDetection.qualityScore >= MIN_ENROLL_QUALITY
                        ? 'border-emerald-400 shadow-[0_0_14px_rgba(16,185,129,0.5)]'
                        : 'border-amber-400'
                    }`}
                    style={{
                      left: `${liveDetection.box.x * 100}%`,
                      top: `${liveDetection.box.y * 100}%`,
                      width: `${liveDetection.box.width * 100}%`,
                      height: `${liveDetection.box.height * 100}%`,
                    }}
                  />
                )}

                <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                  <div
                    className={`w-52 h-64 rounded-full border-2 border-dashed shadow-[0_0_0_9999px_rgba(0,0,0,0.22)] flex items-end justify-center pb-3 transition-colors ${
                      !analysisResult && liveDetection?.multipleFaces
                        ? 'border-rose-500'
                        : !analysisResult &&
                          liveDetection?.status === 'detected' &&
                          liveDetection.qualityScore >= MIN_ENROLL_QUALITY
                        ? 'border-emerald-400'
                        : 'border-white/75'
                    }`}
                  >
                    <span
                      className={`text-[10px] px-2.5 py-0.5 rounded-full font-bold text-center ${
                        !analysisResult && liveDetection?.multipleFaces
                          ? 'bg-rose-600 text-white'
                          : !analysisResult &&
                            liveDetection?.status === 'detected' &&
                            liveDetection.qualityScore >= MIN_ENROLL_QUALITY
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-900/80 text-white'
                      }`}
                    >
                      {analysisResult
                        ? isQualityOkForSave
                          ? `Siap Disimpan (${analysisResult.qualityScore}%)`
                          : 'Perlu Ambil Ulang'
                        : liveDetection?.statusText || 'Posisikan Wajah di Sini'}
                    </span>
                  </div>
                </div>

                <div className="absolute top-3 left-3 px-2 py-1 bg-slate-900/75 backdrop-blur-xs text-white rounded-lg text-[10px] font-semibold">
                  {cameraFacing === 'user' ? 'Kamera Depan' : 'Kamera Belakang'}
                </div>

                {!analysisResult && modelError && (
                  <div className="absolute bottom-3 left-3 right-3 px-3 py-2 bg-rose-600/95 text-white rounded-xl text-[11px] font-bold flex items-center justify-between gap-2 z-20">
                    <span>Pendeteksi wajah gagal dimuat.</span>
                    <button
                      type="button"
                      onClick={() => {
                        setModelError(false);
                        ensureFaceModelsLoaded(true).then((ok) => {
                          setModelReady(ok);
                          setModelError(!ok);
                        });
                      }}
                      className="px-2 py-1 rounded-lg bg-white text-rose-700 text-[10px] font-extrabold cursor-pointer"
                    >
                      Coba Ulang
                    </button>
                  </div>
                )}

                {!analysisResult && (isCameraStarting || (!isCameraActive && !cameraError)) && (
                  <div className="absolute inset-0 bg-slate-950/85 flex flex-col items-center justify-center text-slate-200 p-4 text-center z-10">
                    <Camera className="w-8 h-8 text-purple-400 mb-2 animate-pulse" />
                    <span className="text-xs font-semibold">Menghubungkan Kamera...</span>
                  </div>
                )}

                {!analysisResult && cameraError && (
                  <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center text-white p-5 text-center z-20 gap-3">
                    <AlertCircle className="w-8 h-8 text-rose-400" />
                    <p className="text-xs leading-relaxed text-slate-200 max-w-xs">{cameraError}</p>
                    <button
                      type="button"
                      onClick={handleRetryCamera}
                      className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold cursor-pointer flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Coba Kamera Ulang</span>
                    </button>
                  </div>
                )}
              </div>

              {!analysisResult && liveDetection && isCameraActive && (
                <div
                  className={`px-3.5 py-2.5 rounded-xl border text-[11px] font-medium flex items-center justify-between gap-2 ${
                    liveDetection.multipleFaces || liveDetection.status === 'model_error'
                      ? 'bg-rose-50 border-rose-200 text-rose-900'
                      : liveDetection.status === 'detected' && liveDetection.qualityScore >= MIN_ENROLL_QUALITY
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  <span>{liveDetection.hintText}</span>
                  <span className="font-mono font-bold shrink-0">{liveDetection.qualityScore}%</span>
                </div>
              )}

              {analysisResult && (
                <div
                  className={`p-4 rounded-2xl border text-xs space-y-1.5 ${
                    isQualityOkForSave
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  <div className="flex items-center justify-between font-bold">
                    <span>Skor Kualitas Foto Wajah:</span>
                    <span className="font-mono text-sm">{analysisResult.qualityScore}%</span>
                  </div>
                  <p className="leading-relaxed">
                    {!analysisResult.hasFace
                      ? analysisResult.feedbackMessage
                      : analysisResult.qualityScore < MIN_ENROLL_QUALITY
                      ? `Kualitas foto minimal ${MIN_ENROLL_QUALITY}% agar akurat saat presensi. Silakan ambil ulang di tempat lebih terang.`
                      : 'Foto berkualitas tinggi siap disimpan ke folder Drive Database Wajah dan dipakai untuk verifikasi presensi Anda.'}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleSwitchCamera}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <SwitchCamera className="w-4 h-4 text-purple-600" />
                  <span>Ganti Kamera ({cameraFacing === 'user' ? 'Depan' : 'Belakang'})</span>
                </button>

                {analysisResult ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setAnalysisResult(null)}
                      disabled={isSaving}
                      className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer disabled:opacity-50"
                    >
                      Ambil Ulang
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveEnrollment}
                      disabled={!isQualityOkForSave || isSaving}
                      className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-md disabled:opacity-40 flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <CheckCircle className="w-4 h-4" />
                      <span>{isSaving ? 'Menyimpan...' : 'Simpan Wajah ke Drive'}</span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleCapture}
                    disabled={isCapturing || !isCameraActive || Boolean(cameraError) || !modelReady}
                    className="px-5 py-2.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-bold text-xs shadow-md disabled:opacity-50 flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <Camera className="w-4 h-4" />
                    <span>
                      {isCapturing
                        ? 'Menganalisis Wajah...'
                        : !modelReady
                        ? 'Menyiapkan Pendeteksi...'
                        : 'Ambil Foto Wajah'}
                    </span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* STATE 2: MENUNGGU PERSETUJUAN ADMIN */}
          {isPending && (
            <div className="p-6 rounded-2xl bg-amber-50 border border-amber-200 text-center space-y-3">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center">
                <Clock className="w-7 h-7 animate-pulse" />
              </div>
              <div className="space-y-1">
                <h3 className="font-extrabold text-amber-950 text-sm">
                  Menunggu Persetujuan Admin
                </h3>
                <p className="text-xs text-amber-800 max-w-md mx-auto leading-relaxed">
                  Permintaan izin rekam wajah Anda telah dikirim. Setelah Admin menyetujui, kamera perekaman wajah akan otomatis terbuka di halaman ini.
                </p>
              </div>
              {faceRecord?.requestNote && (
                <div className="inline-block px-3 py-1.5 rounded-xl bg-white/80 border border-amber-200 text-[11px] text-amber-900 font-medium">
                  Catatan: &ldquo;{faceRecord.requestNote}&rdquo;
                </div>
              )}
              {faceRecord?.requestedAt && (
                <p className="text-[10px] text-amber-700 font-mono">
                  Diajukan:{' '}
                  {new Date(faceRecord.requestedAt).toLocaleString('id-ID', {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </p>
              )}
            </div>
          )}

          {/* STATE 3 & 4: BELUM MINTA IZIN / DITOLAK / SUDAH SELESAI */}
          {!isApproved && !isPending && (
            <div className="space-y-4">
              {isRejected && (
                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start gap-2.5">
                  <XCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-extrabold">
                      Permintaan Sebelumnya Ditolak{faceRecord?.approvedBy ? ` oleh ${faceRecord.approvedBy}` : ''}
                    </p>
                    <p className="text-[11px] text-rose-800 mt-0.5">
                      {faceRecord?.reviewNote || 'Silakan hubungi Admin lalu ajukan izin kembali.'}
                    </p>
                  </div>
                </div>
              )}

              <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-4">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-200 text-slate-700 flex items-center justify-center shrink-0">
                    <Lock className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-extrabold text-slate-900 text-sm">
                      Kamera Rekam Wajah Membutuhkan Izin Admin
                    </h3>
                    <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                      Demi keamanan data presensi, setiap {currentUser.role === 'kepala_sekolah' ? 'Kepala Sekolah' : 'staf, guru, dan karyawan'} perlu meminta izin Admin terlebih dahulu untuk mendaftarkan atau memperbarui wajah.
                    </p>
                  </div>
                </div>

                <form onSubmit={handleRequestPermission} className="space-y-3 pt-2 border-t border-slate-200">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Alasan / Catatan Permintaan (Opsional)
                    </label>
                    <input
                      type="text"
                      value={requestNote}
                      onChange={(e) => setRequestNote(e.target.value)}
                      placeholder={
                        hasActiveFace
                          ? 'Contoh: Perbarui foto wajah agar lebih jelas'
                          : 'Contoh: Pendaftaran wajah baru untuk presensi'
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-purple-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isSendingRequest}
                    className="w-full py-3 px-4 rounded-xl bg-purple-600 hover:bg-purple-700 text-white font-extrabold text-xs shadow-md transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                  >
                    <Send className="w-4 h-4" />
                    <span>
                      {isSendingRequest
                        ? 'Mengirim Permintaan...'
                        : hasActiveFace
                        ? 'Minta Izin Pembaruan Wajah ke Admin'
                        : 'Minta Izin Rekam Wajah ke Admin'}
                    </span>
                  </button>
                </form>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Kolom Kanan: Status Database Wajah & Arsip Google Drive */}
      <div className="lg:col-span-5 space-y-4">
        <div className="bg-white rounded-3xl border border-slate-200/80 p-5 shadow-xs space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100 text-xs font-bold uppercase tracking-wider text-slate-700">
            <ShieldCheck className="w-4 h-4 text-purple-600" />
            <span>Status Data Wajah Anda</span>
          </div>

          <div className="flex items-center gap-3.5">
            {previewPhotoUrl ? (
              <img
                src={previewPhotoUrl}
                alt={currentUser.name}
                className="w-16 h-16 rounded-2xl object-cover border-2 border-purple-400 shadow-xs shrink-0"
              />
            ) : (
              <div className="w-16 h-16 rounded-2xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 shrink-0">
                <ScanFace className="w-8 h-8" />
              </div>
            )}
            <div className="min-w-0">
              <div className="font-extrabold text-sm text-slate-900 truncate">{currentUser.name}</div>
              <div className="text-[11px] text-slate-500 font-mono">NIP: {currentUser.nip}</div>
              <div className="mt-1">
                {hasActiveFace && is128D ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <CheckCircle className="w-3 h-3" /> Terdaftar &amp; Akurat 128-D
                  </span>
                ) : hasActiveFace ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                    <AlertCircle className="w-3 h-3" /> Perlu Pembaruan Wajah
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                    <XCircle className="w-3 h-3" /> Belum Terdaftar
                  </span>
                )}
              </div>
            </div>
          </div>

          {hasActiveFace && faceRecord && (
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-[10px] text-slate-400 block font-bold uppercase">Kualitas Foto</span>
                <span className="font-extrabold font-mono text-emerald-700 text-sm">
                  {faceRecord.qualityScore}%
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <span className="text-[10px] text-slate-400 block font-bold uppercase">Status Izin</span>
                <span className="font-bold text-slate-800 text-xs capitalize">
                  {faceRecord.requestStatus === 'menunggu'
                    ? 'Menunggu'
                    : faceRecord.requestStatus === 'disetujui'
                    ? 'Disetujui'
                    : faceRecord.requestStatus === 'ditolak'
                    ? 'Ditolak'
                    : 'Aktif'}
                </span>
              </div>
            </div>
          )}

          <div className="p-3.5 rounded-2xl bg-indigo-50/70 border border-indigo-100 text-xs space-y-1.5">
            <div className="flex items-center gap-1.5 font-bold text-indigo-950">
              <FolderCheck className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Penyimpanan Rapi di Google Drive</span>
            </div>
            <p className="text-[11px] text-indigo-900/80 leading-relaxed">
              Foto wajah disimpan otomatis ke subfolder <strong>Database Wajah</strong> dengan format nama rapi:
            </p>
            <div className="px-2.5 py-1.5 rounded-lg bg-white border border-indigo-200/80 font-mono text-[10px] text-indigo-900 break-all">
              {driveFilename}
            </div>
          </div>

          <div className="text-[11px] text-slate-500 leading-relaxed space-y-1 pt-1">
            <p className="font-bold text-slate-700">Tips hasil foto berkualitas tinggi:</p>
            <p>&bull; Pastikan pencahayaan ruangan terang merata di depan wajah.</p>
            <p>&bull; Lepas masker dan arahkan pandangan lurus ke kamera.</p>
            <p>&bull; Pastikan hanya wajah Anda sendiri yang masuk ke bingkai oval.</p>
          </div>
        </div>
      </div>
    </div>
  );
};
