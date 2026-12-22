/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Layanan Biometrik & Pengenalan Wajah 128-D KITARAJIN
 * Menggunakan @vladmandic/face-api (TinyFaceDetector + FaceLandmark68Tiny + FaceRecognitionNet)
 * yang dimuat lokal dari /models agar akurat, cepat, dan konsisten antara Database Wajah & Presensi.
 */

import * as faceapi from '@vladmandic/face-api';

export type FaceModelStatus = 'idle' | 'loading' | 'ready' | 'error';

export type LiveFaceStatus =
  | 'loading_model'
  | 'model_error'
  | 'no_face'
  | 'multiple_faces'
  | 'too_dark'
  | 'too_bright'
  | 'not_registered'
  | 'legacy_photo_loading'
  | 'legacy_unreadable'
  | 'match'
  | 'mismatch'
  | 'detected';

export interface FaceAnalysisResult {
  hasFace: boolean;
  multipleFaces?: boolean;
  qualityScore: number; // 0 - 100
  embedding: number[]; // Vektor biometrik 128-dimensi
  photoDataUrl: string; // Thumbnail tajam untuk preview & localStorage (maks 360px)
  drivePhotoDataUrl?: string; // Foto berkualitas tinggi untuk Google Drive (maks 720px, JPEG 0.88)
  feedbackMessage?: string;
}

export interface LiveFaceDetectionResult {
  status: LiveFaceStatus;
  faceDetected: boolean;
  multipleFaces: boolean;
  isCentered: boolean;
  qualityScore: number;
  lightingStatus: 'ok' | 'too_dark' | 'too_bright';
  sharpnessOk: boolean;
  similarityScore?: number;
  distance?: number;
  isMatch?: boolean;
  matchedOtherUser?: boolean;
  matchedOtherUserName?: string;
  box?: { x: number; y: number; width: number; height: number };
  statusText: string;
  hintText: string;
}

export interface OtherFaceCandidate {
  userId: string;
  userName?: string;
  embedding: number[];
}

export const BIOMETRIC_DESCRIPTOR_LENGTH = 128;
const MODEL_BASE_URL = '/models';
const DETECTOR_OPTIONS = () =>
  new faceapi.TinyFaceDetectorOptions({
    inputSize: 320,
    scoreThreshold: 0.45,
  });

let modelStatus: FaceModelStatus = 'idle';
let modelLoadPromise: Promise<boolean> | null = null;
let liveCanvas: HTMLCanvasElement | null = null;
const photoDescriptorCache = new Map<string, number[]>();

export function getFaceModelStatus(): FaceModelStatus {
  return modelStatus;
}

export function areFaceModelsLoaded(): boolean {
  return modelStatus === 'ready';
}

/**
 * Memastikan model deteksi, landmark, dan pengenalan wajah 128-D sudah termuat dari /models.
 */
export async function ensureFaceModelsLoaded(forceRetry = false): Promise<boolean> {
  if (modelStatus === 'ready' && !forceRetry) {
    return true;
  }
  if (modelLoadPromise && !forceRetry) {
    return modelLoadPromise;
  }

  modelStatus = 'loading';
  modelLoadPromise = (async () => {
    try {
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_BASE_URL),
        faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODEL_BASE_URL),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_BASE_URL),
      ]);
      modelStatus = 'ready';
      return true;
    } catch (err) {
      console.error('[FaceService] Gagal memuat model biometrik wajah:', err);
      modelStatus = 'error';
      modelLoadPromise = null;
      return false;
    }
  })();

  return modelLoadPromise;
}

/**
 * Cek apakah sebuah vektor adalah descriptor biometrik 128-D valid (bukan data lama 32-D).
 */
export function isBiometricEmbedding(embedding?: number[] | null): embedding is number[] {
  return (
    Array.isArray(embedding) &&
    embedding.length === BIOMETRIC_DESCRIPTOR_LENGTH &&
    embedding.every((v) => typeof v === 'number' && Number.isFinite(v))
  );
}

/**
 * Bulatkan descriptor 128-D ke 4 desimal agar ringkas (~1.1 KB JSON) di Google Sheets & localStorage.
 */
function serializeDescriptor(descriptor: Float32Array | number[]): number[] {
  const out: number[] = new Array(descriptor.length);
  for (let i = 0; i < descriptor.length; i++) {
    out[i] = Number(descriptor[i].toFixed(4));
  }
  return out;
}

/**
 * Jarak Euclidean antara dua vektor wajah 128-D.
 */
export function calculateEuclideanDistance(embeddingA: number[], embeddingB: number[]): number {
  if (!isBiometricEmbedding(embeddingA) || !isBiometricEmbedding(embeddingB)) {
    return Infinity;
  }
  let sumSq = 0;
  for (let i = 0; i < BIOMETRIC_DESCRIPTOR_LENGTH; i++) {
    const diff = embeddingA[i] - embeddingB[i];
    sumSq += diff * diff;
  }
  return Math.sqrt(sumSq);
}

/**
 * Menghitung tingkat kecocokan biometrik (0.0 s/d 1.0) antara 2 descriptor 128-D.
 * Kalibrasi ketat untuk ResNet-34 FaceRecognitionNet:
 *  - Jarak 0.00 - 0.45 (orang sama)      -> 78% - 100%
 *  - Jarak 0.45 - 0.55 (zona batas)      -> 55% - 78% (75% ≈ jarak 0.463)
 *  - Jarak >= 0.55     (orang berbeda)   -> 0% - 55% (ditolak tegas)
 */
export function calculateFaceSimilarity(embeddingA: number[], embeddingB: number[]): number {
  if (!isBiometricEmbedding(embeddingA) || !isBiometricEmbedding(embeddingB)) {
    return 0;
  }
  const distance = calculateEuclideanDistance(embeddingA, embeddingB);
  if (!Number.isFinite(distance)) return 0;

  let score: number;
  if (distance <= 0.45) {
    score = 1 - (distance / 0.45) * 0.22;
  } else if (distance <= 0.55) {
    score = 0.78 - ((distance - 0.45) / 0.1) * 0.23;
  } else {
    score = Math.max(0, 0.55 - ((distance - 0.55) / 0.3) * 0.55);
  }
  return Number(Math.max(0, Math.min(1, score)).toFixed(3));
}

/**
 * Ukur kualitas pencahayaan & ketajaman dari area canvas.
 */
function measureCanvasQuality(canvas: HTMLCanvasElement): {
  avgLuminance: number;
  avgLaplacian: number;
  lightingStatus: 'ok' | 'too_dark' | 'too_bright';
  sharpnessOk: boolean;
} {
  const sampleW = 120;
  const sampleH = 90;
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = sampleW;
  sampleCanvas.height = sampleH;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { avgLuminance: 120, avgLaplacian: 10, lightingStatus: 'ok', sharpnessOk: true };
  }
  ctx.drawImage(canvas, 0, 0, sampleW, sampleH);
  const { data } = ctx.getImageData(0, 0, sampleW, sampleH);

  let totalLum = 0;
  let lapSum = 0;
  const count = sampleW * sampleH;

  for (let y = 0; y < sampleH; y++) {
    for (let x = 0; x < sampleW; x++) {
      const idx = (y * sampleW + x) * 4;
      const lum = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      totalLum += lum;
      if (x > 0 && x < sampleW - 1 && y > 0 && y < sampleH - 1) {
        const lLum = 0.299 * data[idx - 4] + 0.587 * data[idx - 3] + 0.114 * data[idx - 2];
        const rLum = 0.299 * data[idx + 4] + 0.587 * data[idx + 5] + 0.114 * data[idx + 6];
        const tLum =
          0.299 * data[idx - sampleW * 4] +
          0.587 * data[idx - sampleW * 4 + 1] +
          0.114 * data[idx - sampleW * 4 + 2];
        const bLum =
          0.299 * data[idx + sampleW * 4] +
          0.587 * data[idx + sampleW * 4 + 1] +
          0.114 * data[idx + sampleW * 4 + 2];
        lapSum += Math.abs(rLum - lLum) + Math.abs(bLum - tLum);
      }
    }
  }

  const avgLuminance = totalLum / count;
  const avgLaplacian = lapSum / count;
  const lightingStatus: 'ok' | 'too_dark' | 'too_bright' =
    avgLuminance < 32 ? 'too_dark' : avgLuminance > 232 ? 'too_bright' : 'ok';

  return {
    avgLuminance,
    avgLaplacian,
    lightingStatus,
    sharpnessOk: avgLaplacian >= 2.2,
  };
}

function computeQualityScore(
  detectionScore: number,
  lightingStatus: 'ok' | 'too_dark' | 'too_bright',
  sharpnessOk: boolean,
  areaRatio: number
): number {
  let score = Math.round(detectionScore * 100);
  if (areaRatio < 0.05) score -= 18;
  else if (areaRatio >= 0.08 && areaRatio <= 0.6) score = Math.min(99, score + 6);
  if (lightingStatus !== 'ok') score -= 22;
  if (!sharpnessOk) score -= 15;
  return Math.max(10, Math.min(99, score));
}

function scaleCanvasForDetection(sourceCanvas: HTMLCanvasElement, maxWidth = 480): HTMLCanvasElement {
  if (sourceCanvas.width <= maxWidth) return sourceCanvas;
  const scale = maxWidth / sourceCanvas.width;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(sourceCanvas.width * scale));
  out.height = Math.max(1, Math.round(sourceCanvas.height * scale));
  const ctx = out.getContext('2d');
  if (!ctx) return sourceCanvas;
  ctx.drawImage(sourceCanvas, 0, 0, out.width, out.height);
  return out;
}

/**
 * Pipeline tunggal untuk mendeteksi wajah & mengekstrak descriptor 128-D dari sebuah Canvas.
 * Dipakai bersama oleh Registrasi Wajah, Foto Drive Lama, Live Scan, dan Submit Presensi.
 */
async function detectWithDescriptorOnCanvas(canvas: HTMLCanvasElement) {
  const workCanvas = scaleCanvasForDetection(canvas, 480);
  const detections = await faceapi
    .detectAllFaces(workCanvas, DETECTOR_OPTIONS())
    .withFaceLandmarks(true)
    .withFaceDescriptors();

  return {
    workWidth: workCanvas.width,
    workHeight: workCanvas.height,
    detections,
  };
}

/**
 * Ekstrak descriptor 128-D dari URL foto terdaftar (untuk upgrade otomatis data lama 32-D dari Google Drive).
 */
export async function computeDescriptorFromImageUrl(
  imageUrl: string,
  cacheKey?: string
): Promise<{ embedding: number[]; qualityScore: number } | null> {
  if (!imageUrl) return null;
  if (cacheKey && photoDescriptorCache.has(cacheKey)) {
    return { embedding: photoDescriptorCache.get(cacheKey)!, qualityScore: 85 };
  }

  const ready = await ensureFaceModelsLoaded();
  if (!ready) return null;

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timeout = window.setTimeout(() => resolve(null), 10000);

    img.onload = async () => {
      window.clearTimeout(timeout);
      try {
        const maxW = 480;
        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (!srcW || !srcH) {
          resolve(null);
          return;
        }
        const scale = srcW > maxW ? maxW / srcW : 1;
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(srcW * scale));
        c.height = Math.max(1, Math.round(srcH * scale));
        const ctx = c.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, c.width, c.height);

        const { detections, workWidth, workHeight } = await detectWithDescriptorOnCanvas(c);
        if (!detections || detections.length === 0) {
          resolve(null);
          return;
        }
        // Pilih wajah terbesar jika foto referensi kebetulan memiliki latar belakang lain
        const sorted = [...detections].sort(
          (a, b) => b.detection.box.area - a.detection.box.area
        );
        const primary = sorted[0];
        const embedding = serializeDescriptor(primary.descriptor);
        if (cacheKey) {
          photoDescriptorCache.set(cacheKey, embedding);
        }
        const qualityMeta = measureCanvasQuality(c);
        const areaRatio = primary.detection.box.area / Math.max(1, workWidth * workHeight);
        resolve({
          embedding,
          qualityScore: computeQualityScore(
            primary.detection.score,
            qualityMeta.lightingStatus,
            qualityMeta.sharpnessOk,
            areaRatio
          ),
        });
      } catch {
        resolve(null);
      }
    };

    img.onerror = () => {
      window.clearTimeout(timeout);
      resolve(null);
    };

    img.src = imageUrl;
  });
}

/**
 * Mengecek kecocokan sebuah descriptor terhadap kandidat wajah user lain di database.
 */
export function findBestOtherMatch(
  liveEmbedding: number[],
  otherCandidates: OtherFaceCandidate[] | undefined,
  minMatchThreshold: number
): OtherFaceCandidate | null {
  if (!otherCandidates || otherCandidates.length === 0 || !isBiometricEmbedding(liveEmbedding)) {
    return null;
  }
  let bestScore = 0;
  let bestCandidate: OtherFaceCandidate | null = null;
  for (const cand of otherCandidates) {
    if (!isBiometricEmbedding(cand.embedding)) continue;
    const score = calculateFaceSimilarity(liveEmbedding, cand.embedding);
    if (score >= minMatchThreshold && score > bestScore) {
      bestScore = score;
      bestCandidate = cand;
    }
  }
  return bestCandidate;
}

/**
 * Deteksi & verifikasi wajah langsung (real-time) dari elemen <video> kamera.
 */
export async function detectFaceLiveFromVideo(
  videoEl: HTMLVideoElement,
  options?: {
    mirrorHorizontal?: boolean;
    referenceEmbedding?: number[];
    otherCandidates?: OtherFaceCandidate[];
    minMatchThreshold?: number;
    requireRegistration?: boolean;
    isRegistered?: boolean;
    isResolvingReference?: boolean;
    referenceError?: boolean;
  }
): Promise<LiveFaceDetectionResult | null> {
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return null;
  }

  if (modelStatus !== 'ready') {
    if (modelStatus === 'error') {
      return {
        status: 'model_error',
        faceDetected: false,
        multipleFaces: false,
        isCentered: false,
        qualityScore: 0,
        lightingStatus: 'ok',
        sharpnessOk: true,
        statusText: 'Mesin Wajah Gagal Dimuat',
        hintText: 'Muat ulang halaman atau klik Coba Ulang untuk memuat pendeteksi wajah.',
      };
    }
    ensureFaceModelsLoaded().catch(() => {});
    return {
      status: 'loading_model',
      faceDetected: false,
      multipleFaces: false,
      isCentered: false,
      qualityScore: 0,
      lightingStatus: 'ok',
      sharpnessOk: true,
      statusText: 'Menyiapkan Pendeteksi Wajah...',
      hintText: 'Tunggu sebentar, model pengenalan wajah 128-D sedang dimuat.',
    };
  }

  if (!liveCanvas) {
    liveCanvas = document.createElement('canvas');
  }

  const maxW = 420;
  const scale = videoEl.videoWidth > maxW ? maxW / videoEl.videoWidth : 1;
  const targetW = Math.max(160, Math.round(videoEl.videoWidth * scale));
  const targetH = Math.max(120, Math.round(videoEl.videoHeight * scale));
  if (liveCanvas.width !== targetW) liveCanvas.width = targetW;
  if (liveCanvas.height !== targetH) liveCanvas.height = targetH;

  const ctx = liveCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  if (options?.mirrorHorizontal) {
    ctx.save();
    ctx.translate(targetW, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(videoEl, 0, 0, targetW, targetH);
    ctx.restore();
  } else {
    ctx.drawImage(videoEl, 0, 0, targetW, targetH);
  }

  const qualityMeta = measureCanvasQuality(liveCanvas);
  const { detections, workWidth, workHeight } = await detectWithDescriptorOnCanvas(liveCanvas);

  if (qualityMeta.lightingStatus === 'too_dark') {
    return {
      status: 'too_dark',
      faceDetected: false,
      multipleFaces: false,
      isCentered: false,
      qualityScore: 20,
      lightingStatus: 'too_dark',
      sharpnessOk: qualityMeta.sharpnessOk,
      statusText: 'Pencahayaan Terlalu Gelap',
      hintText: 'Cari tempat lebih terang agar wajah terbaca akurat.',
    };
  }

  if (qualityMeta.lightingStatus === 'too_bright') {
    return {
      status: 'too_bright',
      faceDetected: false,
      multipleFaces: false,
      isCentered: false,
      qualityScore: 25,
      lightingStatus: 'too_bright',
      sharpnessOk: qualityMeta.sharpnessOk,
      statusText: 'Cahaya Terlalu Silau',
      hintText: 'Hindari cahaya lampu atau matahari langsung.',
    };
  }

  if (!detections || detections.length === 0) {
    return {
      status: 'no_face',
      faceDetected: false,
      multipleFaces: false,
      isCentered: false,
      qualityScore: 0,
      lightingStatus: qualityMeta.lightingStatus,
      sharpnessOk: qualityMeta.sharpnessOk,
      statusText: 'Wajah Belum Terdeteksi',
      hintText: 'Arahkan wajah lurus ke dalam bingkai oval menghadap kamera.',
    };
  }

  if (detections.length > 1) {
    const firstBox = detections[0].detection.box;
    return {
      status: 'multiple_faces',
      faceDetected: true,
      multipleFaces: true,
      isCentered: false,
      qualityScore: 30,
      lightingStatus: qualityMeta.lightingStatus,
      sharpnessOk: qualityMeta.sharpnessOk,
      isMatch: false,
      box: {
        x: Math.max(0, Math.min(1, firstBox.x / workWidth)),
        y: Math.max(0, Math.min(1, firstBox.y / workHeight)),
        width: Math.max(0.05, Math.min(1, firstBox.width / workWidth)),
        height: Math.max(0.05, Math.min(1, firstBox.height / workHeight)),
      },
      statusText: 'Terdeteksi Lebih dari 1 Wajah',
      hintText: 'Pastikan hanya 1 wajah pemilik akun yang berada di depan kamera.',
    };
  }

  const primary = detections[0];
  const rawBox = primary.detection.box;
  const box = {
    x: Math.max(0, Math.min(1, rawBox.x / workWidth)),
    y: Math.max(0, Math.min(1, rawBox.y / workHeight)),
    width: Math.max(0.05, Math.min(1, rawBox.width / workWidth)),
    height: Math.max(0.05, Math.min(1, rawBox.height / workHeight)),
  };

  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const isCentered = cx >= 0.2 && cx <= 0.8 && cy >= 0.14 && cy <= 0.86;
  const areaRatio = rawBox.area / Math.max(1, workWidth * workHeight);
  const qualityScore = computeQualityScore(
    primary.detection.score,
    qualityMeta.lightingStatus,
    qualityMeta.sharpnessOk,
    areaRatio
  );

  // Mode registrasi wajah (tanpa verifikasi referensi)
  if (!options?.requireRegistration && !options?.referenceEmbedding) {
    return {
      status: 'detected',
      faceDetected: true,
      multipleFaces: false,
      isCentered,
      qualityScore,
      lightingStatus: qualityMeta.lightingStatus,
      sharpnessOk: qualityMeta.sharpnessOk,
      box,
      statusText: isCentered
        ? `Wajah Terdeteksi • Siap Direkam (${qualityScore}%)`
        : 'Posisikan Wajah di Tengah Bingkai',
      hintText: isCentered
        ? 'Wajah terbaca jelas dengan akurasi biometrik tinggi. Klik Ambil Foto Wajah.'
        : 'Geser wajah ke tengah bingkai oval agar hasil registrasi optimal.',
    };
  }

  // Mode presensi: periksa status pendaftaran wajah di database
  if (options?.isRegistered === false) {
    return {
      status: 'not_registered',
      faceDetected: true,
      multipleFaces: false,
      isCentered,
      qualityScore,
      lightingStatus: qualityMeta.lightingStatus,
      sharpnessOk: qualityMeta.sharpnessOk,
      isMatch: false,
      box,
      statusText: 'Wajah Belum Terdaftar di Database',
      hintText: 'Hubungi Admin atau Kepala Sekolah untuk merekam wajah Anda terlebih dahulu.',
    };
  }

  if (options?.isResolvingReference) {
    return {
      status: 'legacy_photo_loading',
      faceDetected: true,
      multipleFaces: false,
      isCentered,
      qualityScore,
      lightingStatus: qualityMeta.lightingStatus,
      sharpnessOk: qualityMeta.sharpnessOk,
      box,
      statusText: 'Memuat Referensi Wajah Database...',
      hintText: 'Tunggu sebentar, sistem sedang mencocokkan foto wajah terdaftar.',
    };
  }

  if (options?.referenceError || !isBiometricEmbedding(options?.referenceEmbedding)) {
    return {
      status: 'legacy_unreadable',
      faceDetected: true,
      multipleFaces: false,
      isCentered,
      qualityScore,
      lightingStatus: qualityMeta.lightingStatus,
      sharpnessOk: qualityMeta.sharpnessOk,
      isMatch: false,
      box,
      statusText: 'Perlu Registrasi Ulang Wajah',
      hintText: 'Data wajah lama tidak dapat diverifikasi akurat. Minta Admin/KS memperbarui foto wajah Anda.',
    };
  }

  const threshold = options.minMatchThreshold ?? 0.75;
  const liveEmbedding = serializeDescriptor(primary.descriptor);
  const distance = calculateEuclideanDistance(liveEmbedding, options.referenceEmbedding);
  const similarityScore = calculateFaceSimilarity(liveEmbedding, options.referenceEmbedding);
  const isMatch = similarityScore >= threshold;
  const pct = Math.round(similarityScore * 100);
  const minPct = Math.round(threshold * 100);

  if (isMatch) {
    return {
      status: 'match',
      faceDetected: true,
      multipleFaces: false,
      isCentered,
      qualityScore,
      lightingStatus: qualityMeta.lightingStatus,
      sharpnessOk: qualityMeta.sharpnessOk,
      similarityScore,
      distance: Number(distance.toFixed(3)),
      isMatch: true,
      box,
      statusText: `✓ Wajah Sesuai Database (${pct}%)`,
      hintText: 'Wajah cocok dengan pemilik akun. Siap melakukan presensi sekarang.',
    };
  }

  // Wajah tidak cocok: cek apakah cocok dengan akun lain di database
  const otherMatch = findBestOtherMatch(liveEmbedding, options.otherCandidates, threshold);
  return {
    status: 'mismatch',
    faceDetected: true,
    multipleFaces: false,
    isCentered,
    qualityScore,
    lightingStatus: qualityMeta.lightingStatus,
    sharpnessOk: qualityMeta.sharpnessOk,
    similarityScore,
    distance: Number(distance.toFixed(3)),
    isMatch: false,
    matchedOtherUser: Boolean(otherMatch),
    matchedOtherUserName: otherMatch?.userName,
    box,
    statusText: otherMatch
      ? `Wajah Tidak Sesuai Akun (${pct}%)`
      : `Wajah Tidak Sesuai Database (${pct}%)`,
    hintText: otherMatch
      ? `Terdeteksi wajah milik akun lain. Gunakan wajah pemilik akun (min. ${minPct}%).`
      : `Kecocokan ${pct}% di bawah batas ${minPct}%. Pastikan wajah sesuai pemilik akun & menghadap lurus.`,
  };
}

/**
 * Mengecilkan foto bukti wajah menjadi thumbnail JPEG ringkas (maks 360px).
 */
function buildCompactThumbnailDataUrl(
  sourceCanvas: HTMLCanvasElement,
  maxDim = 360,
  quality = 0.78
): string {
  try {
    const srcW = sourceCanvas.width || maxDim;
    const srcH = sourceCanvas.height || maxDim;
    if (srcW <= maxDim && srcH <= maxDim) {
      return sourceCanvas.toDataURL('image/jpeg', quality);
    }
    const scale = maxDim / Math.max(srcW, srcH);
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = dstW;
    thumbCanvas.height = dstH;
    const thumbCtx = thumbCanvas.getContext('2d');
    if (!thumbCtx) {
      return sourceCanvas.toDataURL('image/jpeg', 0.72);
    }
    thumbCtx.drawImage(sourceCanvas, 0, 0, dstW, dstH);
    return thumbCanvas.toDataURL('image/jpeg', quality);
  } catch {
    return sourceCanvas.toDataURL('image/jpeg', 0.72);
  }
}

/**
 * Mengekstrak descriptor biometrik 128-D dari sebuah Canvas HTML5.
 * Menggunakan pipeline yang 100% identik dengan deteksi live & verifikasi presensi.
 */
export async function analyzeFaceFromCanvas(
  canvas: HTMLCanvasElement
): Promise<FaceAnalysisResult> {
  const ready = await ensureFaceModelsLoaded();
  if (!ready) {
    return {
      hasFace: false,
      qualityScore: 0,
      embedding: [],
      photoDataUrl: buildCompactThumbnailDataUrl(canvas, 360, 0.78),
      feedbackMessage: 'Model pendeteksi wajah belum berhasil dimuat. Coba ulangi beberapa saat lagi.',
    };
  }

  const qualityMeta = measureCanvasQuality(canvas);
  const { detections, workWidth, workHeight } = await detectWithDescriptorOnCanvas(canvas);
  const photoDataUrl = buildCompactThumbnailDataUrl(canvas, 360, 0.78);

  if (!detections || detections.length === 0) {
    return {
      hasFace: false,
      multipleFaces: false,
      qualityScore: 0,
      embedding: [],
      photoDataUrl,
      feedbackMessage:
        'Wajah tidak terdeteksi di dalam foto. Pastikan pencahayaan cukup terang dan wajah menghadap lurus ke kamera.',
    };
  }

  if (detections.length > 1) {
    return {
      hasFace: false,
      multipleFaces: true,
      qualityScore: 25,
      embedding: [],
      photoDataUrl,
      feedbackMessage:
        'Terdeteksi lebih dari 1 wajah di dalam bingkai. Pastikan hanya 1 wajah yang berada di depan kamera.',
    };
  }

  const primary = detections[0];
  const areaRatio = primary.detection.box.area / Math.max(1, workWidth * workHeight);
  const qualityScore = computeQualityScore(
    primary.detection.score,
    qualityMeta.lightingStatus,
    qualityMeta.sharpnessOk,
    areaRatio
  );
  const embedding = serializeDescriptor(primary.descriptor);
  // Simpan versi resolusi tinggi (720px, JPEG 0.88) untuk diarsipkan rapi di folder Google Drive
  const drivePhotoDataUrl = buildCompactThumbnailDataUrl(canvas, 720, 0.88);

  return {
    hasFace: true,
    multipleFaces: false,
    qualityScore,
    embedding,
    photoDataUrl,
    drivePhotoDataUrl,
    feedbackMessage:
      qualityMeta.lightingStatus === 'too_dark'
        ? 'Wajah terdeteksi, namun foto agak gelap. Disarankan tambah cahaya agar presensi makin akurat.'
        : qualityScore < 55
        ? 'Wajah terdeteksi, namun posisi agak jauh/buram. Dekatkan wajah untuk akurasi terbaik.'
        : 'Wajah terdeteksi sangat jelas & foto berkualitas tinggi siap disimpan ke Drive.',
  };
}
