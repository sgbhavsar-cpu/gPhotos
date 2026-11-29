import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useEscapeLayer } from '../services/escapeStack';
import {
  X,
  ChevronDown,
  Image as ImageIcon,
  ChevronLeft,
  ChevronRight,
  Info,
  Heart,
  Calendar,
  Camera,
  MapPin,
  Users,
  Eye,
  EyeOff,
  Maximize2,
  HardDrive,
  PlayCircle,
  ExternalLink,
  CheckCircle2,
  UserX,
  UserCheck,
  UserMinus,
  Trash2,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RotateCw,
  Sparkles,
  Crop,
  Plus,
  Edit2,
  Scissors,
  Save,
  Copy,
  Sliders,
  Frame,
  FolderPlus,
  Check,
  AlertCircle,
  Cloud,
  CloudOff,
  Download,
  MoreVertical,
  BookImage,
  Star
} from 'lucide-react';
import { Ban } from 'lucide-react';
import { isIgnoredFace } from '../../../types';
import { Photo, Person, DetectedFace, LocationMetadata } from '../../../types';
import { libraryStore, getLocalPhotoUrl } from '../services/libraryStore';
import { getEntry as getPhotoContentEntry, ensureLoaded as ensurePhotoContentLoaded } from '../services/photoContentCache';
import { PhotoAiInfoPanel } from './PhotoAiInfoPanel';
import { ChapterPicker } from './ChapterPicker';
import { zoomForViewMode, type LightboxViewMode } from './viewModeZoom';
import { computeCropDragRect, type CropDragMode } from './cropFrameMath';
import { FaceAvatar } from './FaceAvatar';
import { ReassignFaceModal } from './ReassignFaceModal';
import { PersonNameInput } from './PersonNameInput';
import { LocationPickerModal } from './LocationPickerModal';
import { SetCoverPhotoModal } from './SetCoverPhotoModal';
import { afterPhotoRotated } from '../services/photoRotation';
import { bumpImageVersion } from '../services/imageVersion';
import { evictAndRefreshThumbnail, invalidateSpriteCoordinate } from '../services/asyncImageLoader';
import { authFetch, appendAuthToken, isBrowserMode } from '../services/webAuthClient';
import { isOneDriveBackedPath } from '../services/storageValidation';
import { logger } from '../services/logger';
import { deleteFilesWithProgress } from '../services/deleteProgress';
import { useIsMobile } from '../hooks/useIsMobile';
import { notify, notifyError } from '../services/notifications';

// True only for real, usable coordinates (guards .toFixed / links on undefined or NaN).
const isFiniteCoord = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function getExpressionEmoji(expr?: string): string {
  if (!expr) return '';
  switch (expr.toLowerCase()) {
    case 'happy':
      return '😄';
    case 'sad':
      return '😢';
    case 'surprised':
      return '😮';
    case 'angry':
      return '😠';
    case 'fearful':
      return '😨';
    case 'disgusted':
      return '🤢';
    case 'neutral':
      return '😐';
    default:
      return '';
  }
}


interface PhotoLightboxProps {
  photo: Photo;
  allPhotos: Photo[];
  people: Person[];
  onClose: () => void;
  onSelectPhoto: (photo: Photo) => void;
  onToggleFavorite: (photoId: string) => void;
  onNavigateToPerson?: (personId: string) => void;
  /** Came here from a person's page — highlight that person's face marker (a distinct color from
   *  the normal hover highlight) so it's never lost among a photo's other faces. */
  highlightPersonId?: string | null;
  /** Opened via an explicit "Edit" action elsewhere (e.g. the two-pane explorer) — jump straight
   *  into the editor once the full-resolution photo is actually ready, instead of making the user
   *  open the lightbox and then press Edit themselves. */
  autoEdit?: boolean;
  /** This photo was browsed to (e.g. the two-pane explorer's free-form folder/album browsing), not
   *  necessarily part of the tracked library catalog — a saved edit must stay a plain file
   *  operation: no library catalog entry, no thumbnail-cache generation for it. */
  skipLibrarySync?: boolean;
}

/** Viewer toolbar choices, kept while the app runs. At start: cached image, face boxes off. */
const session = { preview: true, showFaces: false, oneDriveRoots: [] as string[] };

export const PhotoLightbox: React.FC<PhotoLightboxProps> = ({
  photo,
  allPhotos = [],
  people = [],
  onClose,
  onSelectPhoto,
  onToggleFavorite,
  onNavigateToPerson,
  highlightPersonId,
  autoEdit,
  skipLibrarySync,
}) => {
  const isMobile = useIsMobile();
  // On mobile the info panel is a full-width overlay on top of the photo
  // (see the "Right-Side EXIF & Info Inspector" render below), not a
  // side-by-side 370px pane — defaulting it open would hide the photo
  // behind the panel the instant the lightbox opens, so mobile starts closed.
  const [showInfo, setShowInfo] = useState(!isMobile);
  const [videoFailed, setVideoFailed] = useState(false);
  // Phone browsers: the system Back button / back-swipe closes the viewer (instead of leaving the app) — the viewer
  // takes one history entry while it is open.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!isBrowserMode()) return;
    let closedByBack = false;
    history.pushState({ gphotosLightbox: true }, '');
    const onPop = () => { closedByBack = true; onCloseRef.current(); };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      if (!closedByBack && history.state?.gphotosLightbox) history.back(); // closed some other way: drop our entry
    };
  }, []);
  // In a browser (a phone over the LAN) a video is streamed as HLS that the PC cuts and converts on the fly from the
  // original file; players without native HLS (desktop Chrome/Firefox) get the original file directly instead.
  const videoSrc = (() => {
    if (!photo.isVideo) return '';
    const direct = getLocalPhotoUrl(photo.filePath, photo.originalRemotePath, true, 0);
    if (!isBrowserMode() || typeof document === 'undefined' || !document.createElement('video').canPlayType('application/vnd.apple.mpegurl')) return direct;
    const q = new URLSearchParams({ path: photo.filePath });
    if (photo.originalRemotePath) q.set('originalPath', photo.originalRemotePath);
    return appendAuthToken('/api/video/hls?' + q.toString());
  })();
  useEffect(() => setVideoFailed(false), [photo.id]);
  const [showMobileActions, setShowMobileActions] = useState(false);
  // Default off: face marker boxes are an opt-in overlay, not something every photo should open with.
  // Opens the way the toolbar button was last left (off when the app starts). A face scan or tagging may switch the boxes on
  // for the photo in front of you; only the button changes what the next photo does.
  const [showFaces, setShowFaces] = useState(session.showFaces);
  useEffect(() => setShowFaces(session.showFaces), [photo.id]);
  const toggleShowFaces = () => {
    session.showFaces = !showFaces;
    setShowFaces(session.showFaces);
  };
  const [hoveredFaceId, setHoveredFaceId] = useState<string | null>(null);
  const [reassignFace, setReassignFace] = useState<{
    face: DetectedFace;
    currentPersonName: string;
  } | null>(null);
  const [renamePersonState, setRenamePersonState] = useState<{
    personId: string;
    currentName: string;
  } | null>(null);
  const [coverPhotoTarget, setCoverPhotoTarget] = useState<{
    face: DetectedFace;
    personId: string;
    personName: string;
  } | null>(null);

  // Location editing states
  const [isEditingLocation, setIsEditingLocation] = useState(false);
  const [locationInput, setLocationInput] = useState('');
  const [isSavingLocation, setIsSavingLocation] = useState(false);
  const [showLocationPicker, setShowLocationPicker] = useState(false);

  const handleStartEditLocation = () => {
    setIsEditingLocation(true);
    setLocationInput(photo.location?.label || photo.location?.city || '');
  };

  const handleConfirmMapLocation = async (lat: number, lng: number, label: string) => {
    const updatedLocation: LocationMetadata = {
      ...photo.location,
      latitude: lat,
      longitude: lng,
      label: label || photo.location?.label,
      city: label || photo.location?.city,
    };
    libraryStore.updatePhoto({ ...photo, location: updatedLocation });
    setShowLocationPicker(false);
    setIsEditingLocation(false);
    await writeLocationToFile(lat, lng);
  };

  // Date/time editing state
  const [isEditingDate, setIsEditingDate] = useState(false);
  const [dateInput, setDateInput] = useState('');
  const [isSavingDate, setIsSavingDate] = useState(false);

  const toDatetimeLocalValue = (iso: string): string => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const handleStartEditDate = () => {
    setDateInput(toDatetimeLocalValue(photo.dateTaken));
    setIsEditingDate(true);
  };

  // Updates the app's own record immediately either way; also tries to
  // rewrite the actual file's EXIF DateTimeOriginal + mtime (and the
  // network original's, if reachable) so the date is correct wherever the
  // file itself is later opened, not just inside this app.
  const handleSaveDate = async () => {
    if (!dateInput) {
      setIsEditingDate(false);
      return;
    }
    const newDate = new Date(dateInput);
    if (isNaN(newDate.getTime())) {
      setIsEditingDate(false);
      return;
    }
    const newDateIso = newDate.toISOString();

    setIsSavingDate(true);
    try {
      const fileRes = await window.electronAPI?.writePhotoMetadata?.(photo.filePath, { dateIso: newDateIso }, photo.originalRemotePath);
      libraryStore.updatePhoto({ ...photo, dateTaken: newDateIso });
      setIsEditingDate(false);

      if (fileRes?.success) {
        const updatedParts: string[] = [];
        if (fileRes.wroteExif) updatedParts.push('EXIF');
        if (fileRes.wroteOriginal) updatedParts.push('original file');
        setScanStatusMessage(
          fileRes.isQueued
            ? '✓ Date updated. Original storage is offline — it will be updated automatically once it reconnects.'
            : updatedParts.length > 0
            ? `✓ Date updated (${updatedParts.join(' + ')} too).`
            : "✓ Date updated. This file format doesn't support embedded date tags, so only the app record changed."
        );
      } else {
        setScanStatusMessage('✓ Date updated in the app, but the file itself could not be updated.');
        notify('warning', 'Date updated in the app, but the photo file itself could not be updated.', fileRes?.error);
      }
      setTimeout(() => setScanStatusMessage(null), 4500);
    } catch (err) {
      libraryStore.updatePhoto({ ...photo, dateTaken: newDateIso });
      setIsEditingDate(false);
      notifyError('Date saved in the app only — writing it to the file failed', err);
    } finally {
      setIsSavingDate(false);
    }
  };

  // Typing a new place name previously only changed the display label,
  // leaving the old lat/lng in place — so the map pin silently stayed
  // wherever the photo used to be. This geocodes the typed name (same free
  // Nominatim lookup PlacesMapView's "Assign Location" search uses) so the
  // map position actually follows the name; if nothing matches, the label
  // still saves but the coordinates are left alone and the user is pointed
  // at Places to pin it manually instead of silently doing nothing.
  const handleSaveLocation = async () => {
    const clean = locationInput.trim();
    if (!clean) {
      libraryStore.updatePhoto({ ...photo, location: undefined });
      setIsEditingLocation(false);
      return;
    }

    setIsSavingLocation(true);
    let geocoded: { lat: number; lon: number } | null = null;
    let lookupFailed = false;
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(clean)}&limit=1`);
      if (!res.ok) throw new Error(`Place lookup returned HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data) && data[0]) {
        const lat = parseFloat(data[0].lat);
        const lon = parseFloat(data[0].lon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) geocoded = { lat, lon };
      }
    } catch (err) {
      lookupFailed = true;
      notifyError('Place lookup failed (offline?)', err);
    } finally {
      setIsSavingLocation(false);
    }

    const updatedLocation: LocationMetadata = {
      ...photo.location,
      latitude: geocoded ? geocoded.lat : (photo.location?.latitude ?? 0),
      longitude: geocoded ? geocoded.lon : (photo.location?.longitude ?? 0),
      label: clean,
      city: clean,
    };
    libraryStore.updatePhoto({ ...photo, location: updatedLocation });
    setIsEditingLocation(false);

    if (!geocoded) {
      setScanStatusMessage(lookupFailed
        ? `Saved "${clean}" as the label, but the place lookup failed — use "Pin on Map" below to set it manually.`
        : `Saved "${clean}" as the label, but couldn't find map coordinates for it — use "Pin on Map" below to set it manually.`);
      setTimeout(() => setScanStatusMessage(null), 5000);
    } else {
      await writeLocationToFile(geocoded.lat, geocoded.lon);
    }
  };

  // Writes GPS coordinates to the photo's file (local mirror always, plus
  // the network original when reachable — queued for when it reconnects
  // otherwise). Shared by both the geocoded-name save and the map picker.
  const writeLocationToFile = async (lat: number, lng: number) => {
    try {
      const fileRes = await window.electronAPI?.writePhotoMetadata?.(
        photo.filePath,
        { latitude: lat, longitude: lng },
        photo.originalRemotePath
      );
      if (fileRes?.isQueued) {
        setScanStatusMessage('✓ Location updated. Original storage is offline — it will be updated automatically once it reconnects.');
        setTimeout(() => setScanStatusMessage(null), 5000);
      } else if (fileRes && fileRes.success === false) {
        notify('warning', 'Location saved in the app, but the photo file itself could not be updated.', fileRes.error);
      }
    } catch (err) {
      notifyError('Location saved in the app only — writing it to the file failed', err);
    }
  };

  const [imgNaturalSize, setImgNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Zoom and Pan states
  const [zoom, setZoom] = useState<number>(1);
  // How each photo is sized when it opens: "fit" = the picture as it always was (shrunk to fit, never
  // enlarged); "fill" = enlarged to fill as much of the screen as its shape allows; "original" = real
  // pixels, 1:1 (pan by dragging). The choice is remembered across photos and sessions.
  type ViewMode = LightboxViewMode;
  const [viewMode, setViewModeState] = useState<ViewMode>(() => {
    try {
      const saved = localStorage.getItem('gphotos_lightbox_view_mode');
      return saved === 'fit' || saved === 'fill' || saved === 'original' ? saved : 'fill';
    } catch {
      return 'fill';
    }
  });
  const viewModeZoomRef = useRef(1); // the zoom the current mode last produced, to tell whether the user has since zoomed by hand
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);
  // The AI Tags panel reads photoContentCache synchronously; warm its in-memory mirror once so
  // tags from a previous session's Smart Flows runs show up without needing a flow to run first.
  const [, forcePhotoContentRerender] = useState(0);
  useEffect(() => {
    let cancelled = false;
    ensurePhotoContentLoaded().then(() => { if (!cancelled) forcePhotoContentRerender((n) => n + 1); });
    return () => { cancelled = true; };
  }, []);
  const dragStartRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const markerDownRef = useRef<{ x: number; y: number } | null>(null);
  // While panning, the transform is written straight to the stage element (this component is
  // ~3000 lines; re-rendering it per mousemove made dragging a zoomed photo janky). React state
  // (`pan`) is only committed on release. React doesn't touch style.transform in between as long
  // as pan/zoom state — and so the transform string it renders — hasn't changed.
  const stageRef = useRef<HTMLDivElement>(null);
  const livePanRef = useRef<{ x: number; y: number } | null>(null);

  // Single Photo Scanning & Manual Tagging states
  const [isScanningSinglePhoto, setIsScanningSinglePhoto] = useState(false);
  const [scanStatusMessage, setScanStatusMessage] = useState<string | null>(null);
  const [isTaggingMode, setIsTaggingMode] = useState(false);
  const [drawBox, setDrawBox] = useState<{ startX: number; startY: number; currentX: number; currentY: number } | null>(null);

  // Check if original full-resolution photo is available on network storage
  const [isOriginalAvailable, setIsOriginalAvailable] = useState<boolean | null>(null);
  const [isLightboxImgLoaded, setIsLightboxImgLoaded] = useState(false);
  const [lightboxImgError, setLightboxImgError] = useState(false);
  // A browser session starts on the user's remembered choice (preview on a phone by default) so the first photo does not
  // load the full-resolution original just to be replaced by the preview a moment later.
  const [fallbackToThumbnail, setFallbackToThumbnail] = useState(() => {
    if (!isBrowserMode()) return session.preview && !!photo.isVirtual && !!photo.originalRemotePath && isOneDriveBackedPath(photo.originalRemotePath, session.oneDriveRoots);
    let saved: string | null = null;
    try { saved = localStorage.getItem('gphotos_viewer_quality'); } catch {}
    return saved ? saved === 'preview' : isMobile;
  });

  // OneDrive roots, fetched once — used to default a OneDrive-backed photo
  // to its cached thumbnail instead of the full-resolution original, so
  // simply browsing through the lightbox doesn't hydrate every OneDrive
  // file it passes over. A toolbar toggle lets the user explicitly ask for
  // the real full-resolution original when they actually need it.
  // On the desktop the toolbar button's last choice (session.preview) holds until the app closes.
  // In a phone / browser session this ref carries the user's saved choice instead.
  const userFallbackPreference = useRef<boolean | null>(null);
  // In a phone / browser session the choice between the cached preview and the full-resolution original is the user's
  // (it costs mobile data), is remembered, and a phone defaults to the lighter preview until they ask for more.
  if (userFallbackPreference.current === null && isBrowserMode()) {
    let saved: string | null = null;
    try { saved = localStorage.getItem('gphotos_viewer_quality'); } catch {}
    userFallbackPreference.current = saved ? saved === 'preview' : isMobile;
  }
  const toggleQuality = () => {
    const next = !fallbackToThumbnail;
    userFallbackPreference.current = next;
    try { localStorage.setItem('gphotos_viewer_quality', next ? 'preview' : 'full'); } catch {}
    setFallbackToThumbnail(next);
  };
  const [downloading, setDownloading] = useState(false);
  // Saves the original file to the device. The server streams it as an attachment; checking first (a 1-byte range) means an
  // offline original produces a clear message here instead of a failed download in the browser.
  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const q = new URLSearchParams({ path: photo.filePath, preferOriginal: '1', download: '1' });
      if (photo.originalRemotePath) q.set('originalPath', photo.originalRemotePath);
      const url = '/api/photo?' + q.toString();
      const probe = await authFetch(url, { headers: { Range: 'bytes=0-0' } });
      if (!probe.ok && probe.status !== 206) {
        notify('error', probe.status === 404 ? 'The original file is offline right now, so it cannot be downloaded.' : 'This file cannot be downloaded.');
        return;
      }
      const a = document.createElement('a');
      a.href = appendAuthToken(url);
      a.download = photo.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      notifyError('Download', err);
    } finally {
      setDownloading(false);
    }
  };
  const [oneDriveRoots, setOneDriveRoots] = useState<string[]>(session.oneDriveRoots);
  useEffect(() => {
    window.electronAPI?.getOneDriveStatus?.().then((status) => {
      if (status?.detectedRoots) {
        session.oneDriveRoots = status.detectedRoots;
        setOneDriveRoots(status.detectedRoots);
      }
    }).catch(() => {});
  }, []);
  const isOneDriveBacked = !!(photo.isVirtual && photo.originalRemotePath && isOneDriveBackedPath(photo.originalRemotePath, oneDriveRoots));

  useEffect(() => {
    let isMounted = true;
    if (photo.isVirtual && photo.originalRemotePath && window.electronAPI?.checkFileExists) {
      window.electronAPI.checkFileExists(photo.originalRemotePath).then((exists) => {
        if (isMounted) setIsOriginalAvailable(exists);
      }).catch(() => {
        // Unknown => treat as offline so the UI falls back to the cached mirror instead of staying "unknown" forever.
        if (isMounted) setIsOriginalAvailable(false);
      });
    } else if (!photo.isVirtual) {
      // Regular local photo stored on current machine is always available
      setIsOriginalAvailable(true);
    } else {
      setIsOriginalAvailable(false);
    }
    return () => {
      isMounted = false;
    };
  }, [photo.id, photo.originalRemotePath, photo.isVirtual]);

  // Once a OneDrive-backed original has been explicitly viewed full-res and
  // the user moves away from it, ask OneDrive to free the local space back
  // up again — mirrors the same reclaim-after-use pattern the sync pipeline
  // already follows, just for this on-demand ad-hoc view.
  const previousFullResOneDrivePath = useRef<string | null>(null);
  useEffect(() => {
    if (isOneDriveBacked && !fallbackToThumbnail && photo.originalRemotePath) {
      previousFullResOneDrivePath.current = photo.originalRemotePath;
    }
    return () => {
      if (previousFullResOneDrivePath.current) {
        Promise.resolve(window.electronAPI?.markOneDriveReclaimable?.([previousFullResOneDrivePath.current])).catch(() => {});
        previousFullResOneDrivePath.current = null;
      }
    };
  }, [photo.id, isOneDriveBacked, fallbackToThumbnail, photo.originalRemotePath]);

  // Reset zoom & pan when photo changes
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    livePanRef.current = null;
    if (stageRef.current) stageRef.current.style.transform = 'translate(0px, 0px) scale(1)';
    setIsDragging(false);
    setIsTaggingMode(false);
    setScanStatusMessage(null);
    setIsEditing(false);
    setEditRotation(0);
    rotateStateRef.current = { photoId: photo.id, queued: 0, busy: false, applied: 0 };
    setEditFlipH(false);
    setIsEditingLocation(false);
    setIsLightboxImgLoaded(false);
    setLightboxImgError(false);
    // A OneDrive-backed photo starts on the cached thumbnail (avoids downloading it just by browsing past) until the user
    // switches with the toolbar button; photos without that button show full resolution.
    setFallbackToThumbnail(
      userFallbackPreference.current !== null ? userFallbackPreference.current : isOneDriveBacked && session.preview
    );
  }, [photo.id, isOneDriveBacked]);

  // Album states
  const [showAddToAlbumModal, setShowAddToAlbumModal] = useState(false);
  const [targetAlbumId, setTargetAlbumId] = useState('new');
  const [newAlbumTitle, setNewAlbumTitle] = useState('');
  const [albumToast, setAlbumToast] = useState<string | null>(null);
  const [targetChapterId, setTargetChapterId] = useState('');

  const handleAddPhotoToAlbum = (e: React.FormEvent) => {
    e.preventDefault();
    let albumName = '';
    let chapterName: string | undefined;
    const currentAlbums = libraryStore.getState().albums || [];
    if (targetAlbumId === 'new') {
      if (!newAlbumTitle.trim()) return;
      const created = libraryStore.createAlbum(newAlbumTitle.trim());
      libraryStore.addPhotosToAlbum(created.id, [photo.id]);
      albumName = created.title;
    } else {
      const existing = currentAlbums.find((a) => a.id === targetAlbumId);
      if (!existing) return;
      if (targetChapterId) {
        libraryStore.addPhotosToChapter(existing.id, targetChapterId, [photo.id]);
        chapterName = existing.chapters?.find((c) => c.id === targetChapterId)?.title;
      } else {
        libraryStore.addPhotosToAlbum(existing.id, [photo.id]);
      }
      albumName = existing.title;
    }
    setAlbumToast(`✓ Added photo to album "${albumName}"${chapterName ? ` → "${chapterName}"` : ''}!`);
    setTimeout(() => setAlbumToast(null), 3000);
    setShowAddToAlbumModal(false);
    setNewAlbumTitle('');
  };

  // Albums this photo already belongs to, plus quick "Add to X" buttons for
  // the two albums most recently added to (excluding ones it's already in)
  // — covers the common case of dropping a photo into whatever album you're
  // actively curating without opening the full picker.
  const allAlbums = libraryStore.getState().albums || [];
  const photoAlbums = allAlbums.filter((a) => a.photoIds.includes(photo.id));
  const quickAddAlbums = allAlbums
    .filter((a) => !a.photoIds.includes(photo.id))
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 2);

  const [quickAddChapterPickerAlbumId, setQuickAddChapterPickerAlbumId] = useState<string | null>(null);

  const showAlbumToast = (message: string) => {
    setAlbumToast(message);
    setTimeout(() => setAlbumToast(null), 3000);
  };

  // One click: an album with chapters goes straight into its last-used chapter (falls back to
  // opening the chapter picker if that chapter was since deleted); a plain album adds flat, as before.
  const handleQuickAddToAlbum = (albumId: string, albumTitle: string) => {
    const album = allAlbums.find((a) => a.id === albumId);
    if (album?.chapters?.length) {
      if (album.lastUsedChapterId) {
        libraryStore.addPhotosToChapter(albumId, album.lastUsedChapterId, [photo.id]);
        const chapterTitle = album.chapters.find((c) => c.id === album.lastUsedChapterId)?.title;
        showAlbumToast(`✓ Added to "${albumTitle}"${chapterTitle ? ` → "${chapterTitle}"` : ''}!`);
      } else {
        setQuickAddChapterPickerAlbumId(albumId);
      }
      return;
    }
    libraryStore.addPhotosToAlbum(albumId, [photo.id]);
    showAlbumToast(`✓ Added to "${albumTitle}"!`);
  };

  const handleQuickAddToChapter = (albumId: string, albumTitle: string, chapterId: string | null) => {
    if (chapterId) libraryStore.addPhotosToChapter(albumId, chapterId, [photo.id]);
    else libraryStore.addPhotosToAlbum(albumId, [photo.id]);
    const chapterTitle = chapterId ? allAlbums.find((a) => a.id === albumId)?.chapters?.find((c) => c.id === chapterId)?.title : null;
    showAlbumToast(`✓ Added to "${albumTitle}"${chapterTitle ? ` → "${chapterTitle}"` : ''}!`);
    setQuickAddChapterPickerAlbumId(null);
  };

  const handleQuickAddNewChapter = (albumId: string, albumTitle: string, title: string) => {
    const chapter = libraryStore.createChapter(albumId, title, [photo.id]);
    if (chapter) showAlbumToast(`✓ Added to "${albumTitle}" → "${chapter.title}"!`);
    setQuickAddChapterPickerAlbumId(null);
  };

  // In-App Editing states (Rotate, Crop, Save to Source)
  const isHeic = /\.(heic|heif)$/i.test(photo.fileName || photo.filePath || photo.originalRemotePath || '');
  // Editing must bake pixels from whatever's currently in imgRef.current — if that's the blurred
  // placeholder, the downsized OneDrive-offline fallback, or a failed load, a save would silently
  // and permanently degrade the photo to that resolution. True full-res is only guaranteed once the
  // image has loaded (isLightboxImgLoaded), didn't error, isn't the explicit "show cached thumbnail"
  // toggle (fallbackToThumbnail), and the original is actually reachable (isOriginalAvailable).
  // HEIC is exempt: its editor always bakes onto the local mirror thumbnail by design (see
  // handleApplyEdit's HEIC branch), so there's no higher-resolution source to wait for.
  const isFullResDisplayed = isLightboxImgLoaded && !lightboxImgError && !fallbackToThumbnail && isOriginalAvailable !== false;
  const canEditNow = isHeic || isFullResDisplayed;
  const [isEditing, setIsEditing] = useState(false);
  // autoEdit fires once canEditNow actually becomes true (not on mount) — opening straight into the
  // editor on a photo that isn't ready yet would show the same placeholder/offline pixels canEditNow
  // exists to keep Save from baking in. A ref (not state) so exiting edit mode manually afterward
  // doesn't make this effect re-fire and reopen it.
  const autoEditFiredRef = useRef(false);
  useEffect(() => {
    if (autoEdit && canEditNow && !autoEditFiredRef.current && !photo.isVideo) {
      autoEditFiredRef.current = true;
      setIsEditing(true);
    }
  }, [autoEdit, canEditNow, photo.isVideo]);
  const [editRotation, setEditRotation] = useState<number>(0);
  const [editFlipH, setEditFlipH] = useState(false);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  // Crop tool: cropRect is normalized (0-1) relative to the currently displayed
  // (rotated/flipped) image box. Only usable at 0°/180° rotation, since a 90°/270°
  // CSS rotation on the <img> doesn't reflow its layout box, which would make the
  // overlay's coordinates disagree with the rotated canvas built in handleApplyEdit.
  const [isCropping, setIsCropping] = useState(false);
  const [cropRect, setCropRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  // PowerPoint-style crop: cropRect is always shown as a handled frame (not drawn from
  // scratch). cropDrag tracks an in-progress move/resize by which handle is held.
  const [cropDrag, setCropDrag] = useState<{
    mode: CropDragMode;
    startX: number;
    startY: number;
    startRect: { x: number; y: number; width: number; height: number };
  } | null>(null);

  // A pending 90°/270° rotation invalidates any crop selection's coordinate frame.
  useEffect(() => {
    setCropRect(null);
    setIsCropping(false);
    setCropDrag(null);
  }, [editRotation]);

  const handleApplyEdit = async (saveAsCopy: boolean) => {
    if (!imgRef.current) return;
    // Root-cause guard (not just the toolbar buttons' disabled state): whatever triggers a save,
    // it must never bake the placeholder/downsized/offline-fallback pixels currently in imgRef.
    if (!canEditNow) {
      notify('warning', 'Still loading the full-resolution photo — try again once it finishes.');
      return;
    }
    setIsSavingEdit(true);

    try {
      const img = imgRef.current;
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D rendering context not available');

      const isRotated90 = (editRotation % 180) !== 0;
      const naturalW = img.naturalWidth || photo.width || 2000;
      const naturalH = img.naturalHeight || photo.height || 1500;

      canvas.width = isRotated90 ? naturalH : naturalW;
      canvas.height = isRotated90 ? naturalW : naturalH;

      ctx.save();
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((editRotation * Math.PI) / 180);
      if (editFlipH) {
        ctx.scale(-1, 1);
      }
      ctx.drawImage(img, -naturalW / 2, -naturalH / 2);
      ctx.restore();

      let finalCanvas: HTMLCanvasElement = canvas;
      if (cropRect && cropRect.width > 0.001 && cropRect.height > 0.001) {
        const cx = Math.max(0, Math.round(cropRect.x * canvas.width));
        const cy = Math.max(0, Math.round(cropRect.y * canvas.height));
        const cw = Math.max(1, Math.min(canvas.width - cx, Math.round(cropRect.width * canvas.width)));
        const ch = Math.max(1, Math.min(canvas.height - cy, Math.round(cropRect.height * canvas.height)));
        const cropCanvas = document.createElement('canvas');
        cropCanvas.width = cw;
        cropCanvas.height = ch;
        const cctx = cropCanvas.getContext('2d');
        if (cctx) {
          cctx.drawImage(canvas, cx, cy, cw, ch, 0, 0, cw, ch);
          finalCanvas = cropCanvas;
        }
      }

      const base64Data = finalCanvas.toDataURL('image/jpeg', 0.94);

      if (window.electronAPI?.editPhoto) {
        const res = await window.electronAPI.editPhoto({
          filePath: photo.filePath,
          originalPath: photo.originalRemotePath,
          base64Data,
          saveAsCopy,
          mirrorThumbnailPath: photo.isVirtual ? photo.filePath : undefined,
          // For HEIC-sourced photos, the saved bytes are always a baked JPEG
          // preview of the local mirror thumbnail — the remote .heic master
          // is never touched. Passing the rotation delta lets the main
          // process record it in the shared rotation-flag store (keyed by
          // both the local and remote paths), so viewing the photo at full
          // resolution later — which reads the untouched remote master —
          // still shows it rotated instead of silently reverting.
          rotationDegrees: editRotation !== 0 ? editRotation : undefined,
        });

        if (res.success && res.newPhoto) {
          // skipLibrarySync (two-pane explorer's free-form browsing): this file may not be part of
          // the tracked library/mirror catalog at all, so a save must stay a plain file operation —
          // no catalog entry, no cache thumbnail generated for it.
          if (!skipLibrarySync) {
            libraryStore.updatePhoto(res.newPhoto);
          }
          // Recreate the thumbnail immediately rather than leaving the grid to show stale pixels
          // until some later, unrelated refresh: bump the cache-busting version on every path whose
          // bytes may have changed (the source itself, and — for a virtual/OneDrive mirror — its
          // separately-cached local thumbnail file), evict+refetch the grid's in-memory batch
          // thumbnail, and drop any pre-baked sprite tile so a card falls back to the fresh one.
          // bumpImageVersion always runs — this lightbox's own <img> must show the new bytes on an
          // in-place overwrite whether or not the photo is catalog-tracked; the rest is cache
          // generation for the (library-only) grid/people views, which skipLibrarySync opts out of.
          const changedPaths = [...new Set([photo.filePath, res.newPhoto.filePath].filter(Boolean))] as string[];
          bumpImageVersion(...changedPaths);
          if (!skipLibrarySync) {
            for (const p of changedPaths) {
              evictAndRefreshThumbnail(p, res.newPhoto.originalRemotePath, 500);
              invalidateSpriteCoordinate(p);
            }
          }
          setScanStatusMessage(
            saveAsCopy
              ? '✓ Saved as new edited photo copy!'
              : '✓ Photo saved to source file (backup .bak preserved)!'
          );
          setIsEditing(false);
          setEditRotation(0);
          setEditFlipH(false);
          setCropRect(null);
          setIsCropping(false);
        } else {
          notifyError('Save photo', res.error || 'Unknown error');
        }
      } else {
        setScanStatusMessage('✓ Photo orientation updated!');
        setIsEditing(false);
      }
    } catch (err: any) {
      notifyError('Save photo edit', err);
    } finally {
      setIsSavingEdit(false);
      setTimeout(() => setScanStatusMessage(null), 4000);
    }
  };

  // Sync natural dimensions from image if already loaded
  useEffect(() => {
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      setImgNaturalSize({
        width: imgRef.current.naturalWidth,
        height: imgRef.current.naturalHeight,
      });
    }
  }, [photo.id, photo.filePath]);

  // Re-apply the chosen view mode once a photo has been laid out (covers an already-cached picture whose
  // load event fired before the zoom reset for the new photo ran).
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const img = imgRef.current;
      if (img && img.complete && img.naturalWidth > 0) applyViewMode(viewMode);
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo.id]);

  // Quick rotate. Clicks made while a rotation is in flight add up and are applied as ONE rotation afterwards.
  // `editRotation` is only a CSS preview of what was requested: the part that is already in the file's pixels
  // (`applied`) is dropped when the rotated picture has actually loaded (see the <img> onLoad), so there is
  // neither a flash of the old orientation nor a double rotation.
  const rotateStateRef = useRef({ photoId: photo.id, queued: 0, busy: false, applied: 0 });
  // Each click only turns the on-screen preview and restarts a 5 s timer; the file on disk is rotated ONCE,
  // 5 s after the last click (people usually need 2-3 clicks to get a picture upright). Navigating away or
  // closing flushes it immediately so nothing is lost.
  const ROTATE_DELAY_MS = 5000;
  const rotateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleQuickRotate = () => {
    const st = rotateStateRef.current;
    if (st.busy && st.photoId !== photo.id) return; // the previous photo's rotation is still finishing
    if (st.photoId !== photo.id) Object.assign(st, { photoId: photo.id, queued: 0, applied: 0 });
    setEditRotation((r) => (r + 90) % 360);
    st.queued = (st.queued + 90) % 360;
    if (rotateTimerRef.current) clearTimeout(rotateTimerRef.current);
    rotateTimerRef.current = setTimeout(() => { rotateTimerRef.current = null; void flushRotation(); }, ROTATE_DELAY_MS);
  };
  const flushRotation = async () => {
    const st = rotateStateRef.current;
    if (st.busy || st.queued === 0) return;
    st.busy = true;
    const target = photo;
    let inFlight = 0; // degrees currently being written (not yet in the file)
    try {
      while (st.queued !== 0) {
        const degrees = st.queued;
        st.queued = 0;
        inFlight = degrees;
        const localPath = target.filePath;
        const remotePath = target.originalRemotePath;
        let res: any = null;
        if (window.electronAPI?.rotatePhoto) {
          res = await window.electronAPI.rotatePhoto(localPath, degrees, remotePath);
        } else {
          const fetchRes = await authFetch('/api/rotate-photo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filePath: localPath, originalRemotePath: remotePath, rotationDegrees: degrees }),
          });
          if (fetchRes.ok) res = await fetchRes.json();
        }
        if (!res || res.success === false) {
          throw new Error(res?.error || res?.message || 'The photo could not be rotated on disk');
        }

        // If HEIC photo, flag and persist updated rotation to libraryStore
        const isTargetHeic = /\.(heic|heif)$/i.test(localPath) || /\.(heic|heif)$/i.test(remotePath || '');
        if (res?.isHeic || isTargetHeic || res?.isHeicRotated) {
          const newRot = res?.heicRotation ?? (((target.heicRotation || target.rotation || 0) + degrees) % 360);
          libraryStore.updatePhoto({ ...target, isHeicRotated: newRot !== 0, heicRotation: newRot, rotation: newRot });
        }

        // Mark the degrees as "in the file now" BEFORE the URL changes, so the load handler can subtract them.
        st.applied = (st.applied + degrees) % 360;
        inFlight = 0;
        await afterPhotoRotated(target, degrees, 500);
        if (res?.isQueued) {
          // The common case now for a virtual-mirror photo: the local thumbnail is already rotated
          // (what's on screen right now), and the full-resolution original finishes in the
          // background — rotatePhotoWithOfflineQueue never rotates it inline, online or not, so this
          // IPC call doesn't sit blocked on a possibly-slow network write.
          setScanStatusMessage('✓ Rotated. The full-resolution original is finishing in the background.');
        } else {
          setScanStatusMessage('✓ Rotated 90° clockwise');
        }
        setTimeout(() => setScanStatusMessage(null), 2500);
      }
    } catch (err: any) {
      // What was requested but never reached the file (the failed rotation and anything queued behind it):
      // drop that part of the preview so the picture does not lie.
      const unapplied = (inFlight + st.queued) % 360;
      setEditRotation((r) => (r - unapplied + 360) % 360);
      st.queued = 0;
      notifyError('Rotate photo', err);
    } finally {
      st.busy = false;
    }
  };

  // Leaving this photo (or closing the lightbox) applies a pending rotation right away instead of dropping it.
  useEffect(() => () => {
    if (rotateTimerRef.current) {
      clearTimeout(rotateTimerRef.current);
      rotateTimerRef.current = null;
      void flushRotation();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [photo.id]);

  // Helper to compute normalized coordinates across resolutions
  const getFaceNormalizedCoords = (
    face: DetectedFace,
    currentPhoto: Photo,
    imgNatural: { width: number; height: number }
  ) => {
    if (face.imageWidth && face.imageHeight && face.imageWidth > 0 && face.imageHeight > 0) {
      return {
        x: face.box.x / face.imageWidth,
        y: face.box.y / face.imageHeight,
        width: face.box.width / face.imageWidth,
        height: face.box.height / face.imageHeight,
      };
    }

    const photoW = currentPhoto.width || imgNatural.width || 500;
    const photoH = currentPhoto.height || imgNatural.height || 500;
    const maxDim = Math.max(photoW, photoH);

    // If face box was detected on 500px thumbnail:
    if (maxDim > 505 && face.box.x + face.box.width <= 505 && face.box.y + face.box.height <= 505) {
      const scale = 500 / maxDim;
      const thumbW = Math.max(1, Math.round(photoW * scale));
      const thumbH = Math.max(1, Math.round(photoH * scale));
      return {
        x: face.box.x / thumbW,
        y: face.box.y / thumbH,
        width: face.box.width / thumbW,
        height: face.box.height / thumbH,
      };
    }

    // face.box was measured against the photo's true full-resolution
    // dimensions (photoW/photoH, from EXIF metadata), NOT necessarily
    // whatever is currently on screen — a OneDrive-backed photo defaults to
    // showing its small cached thumbnail, whose natural size is unrelated to
    // the coordinate space the box was computed in. photoW/photoH must win
    // here; imgNatural is only a last-resort fallback for the rare case
    // metadata width/height is missing entirely.
    const baseW = photoW || imgNatural.width || 1;
    const baseH = photoH || imgNatural.height || 1;
    return {
      x: face.box.x / baseW,
      y: face.box.y / baseH,
      width: face.box.width / baseW,
      height: face.box.height / baseH,
    };
  };

  // Per-photo forced "Detect Faces" button (requirement: a locked photo —
  // all faces already confirmed — stays locked and un-rescanned until the
  // user explicitly clicks this). Detection, clustering and persistence all
  // happen in the main process now (see faceDetectionEngine.ts +
  // pipelineOrchestrator.ts); this just adopts the authoritative result.
  const handleScanFacesInPhoto = async () => {
    if (isScanningSinglePhoto) return;

    // Requirement: face detection must not run against an unreachable
    // network storage, ad-hoc or otherwise (offline edits like confirm/
    // reassign/delete-mark remain available regardless). isOriginalAvailable
    // is already tracked (see the effect above) for the full-res viewer.
    if (photo.isVirtual && isOriginalAvailable === false) {
      setScanStatusMessage('Storage unavailable — reconnect to detect faces.');
      setTimeout(() => setScanStatusMessage(null), 3500);
      return;
    }

    if (!window.electronAPI?.detectFacesForced) return;

    setIsScanningSinglePhoto(true);
    setScanStatusMessage('Scanning faces with precision matching...');

    logger.debug('PhotoLightbox', 'detectFacesForced: sending photo to main process', {
      photoId: photo.id,
      isVirtual: photo.isVirtual,
      storageName: photo.storageName,
      filePath: photo.filePath,
      originalRemotePath: photo.originalRemotePath,
    });

    try {
      const result = await window.electronAPI.detectFacesForced(photo);
      logger.info('PhotoLightbox', 'detectFacesForced: IPC result received', {
        photoId: photo.id,
        faceCount: result.faceCount,
        actualFacesArrayLength: result.faces?.length ?? -1,
        faceIds: (result.faces || []).map((f: DetectedFace) => f.id),
        peopleCount: result.people?.length ?? -1,
        locked: result.locked,
        ran: result.ran,
        skippedReason: result.skippedReason,
      });
      libraryStore.applyServerDetectedFaces(
        [{ photoId: photo.id, faces: result.faces, faceScanCompleted: true, facesLocked: result.locked }],
        result.people
      );
      const afterPhoto = libraryStore.getState().photos.find((p) => p.id === photo.id);
      logger.info('PhotoLightbox', 'detectFacesForced: local store state after applyServerDetectedFaces', {
        photoId: photo.id,
        storedFacesLength: afterPhoto?.faces?.length ?? -1,
        storedFacesLocked: afterPhoto?.facesLocked,
        storedFaceScanCompleted: afterPhoto?.faceScanCompleted,
      });
      setShowFaces(true);
      setScanStatusMessage(`Scan complete: ${result.faceCount} face${result.faceCount === 1 ? '' : 's'} recognized!`);
      setTimeout(() => setScanStatusMessage(null), 3500);
    } catch (err) {
      logger.error('PhotoLightbox', 'detectFacesForced: threw an exception', { photoId: photo.id, err: String(err) });
      notifyError('Scan faces', err);
      setScanStatusMessage('Error scanning faces.');
      setTimeout(() => setScanStatusMessage(null), 3500);
    } finally {
      setIsScanningSinglePhoto(false);
    }
  };

  const currentIndex = useMemo(() => allPhotos.findIndex((p) => p.id === photo.id), [allPhotos, photo.id]);
  const hasPrev = currentIndex > 0;
  const hasNext = currentIndex < allPhotos.length - 1;

  const handlePrev = () => {
    if (hasPrev) onSelectPhoto(allPhotos[currentIndex - 1]);
  };

  const handleNext = () => {
    if (hasNext) onSelectPhoto(allPhotos[currentIndex + 1]);
  };

  const [deletingPhoto, setDeletingPhoto] = useState(false);
  const handleDeletePhoto = async () => {
    if (!window.confirm(`Permanently delete "${photo.fileName}" from disk? This cannot be undone and the file cannot be restored from the Recycle Bin.`)) return;
    setDeletingPhoto(true);
    try {
      const path = photo.originalRemotePath || photo.filePath;
      const { deletedPaths } = await deleteFilesWithProgress([path]);
      if (!deletedPaths.includes(path)) {
        notify('error', 'The photo could not be deleted.');
        return;
      }
      const next = allPhotos[currentIndex + 1] ?? allPhotos[currentIndex - 1];
      libraryStore.removePhotos([photo.id]);
      notify('success', 'Photo permanently deleted.');
      if (next) onSelectPhoto(next);
      else onClose();
    } catch (err) {
      notifyError('Delete photo', err);
    } finally {
      setDeletingPhoto(false);
    }
  };

  // Mouse wheel zoom handler
  const handleWheel =(e: React.WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();

    // Zooming mid-drag: commit the pan drawn so far so the queued setPan(prev => ...) builds on it.
    if (livePanRef.current) {
      const live = livePanRef.current;
      livePanRef.current = null;
      setPan(live);
    }

    const zoomStep = 1.15;
    let newZoom = e.deltaY < 0 ? zoom * zoomStep : zoom / zoomStep;

    if (newZoom < 1.05) {
      newZoom = 1;
      setPan({ x: 0, y: 0 });
    } else if (newZoom > 6) {
      newZoom = 6;
    }

    // Pan towards cursor when zooming
    if (containerRef.current && newZoom > 1 && zoom > 0) {
      const rect = containerRef.current.getBoundingClientRect();
      const mouseX = e.clientX - (rect.left + rect.width / 2);
      const mouseY = e.clientY - (rect.top + rect.height / 2);

      const scaleRatio = newZoom / zoom;
      setPan((prev) => ({
        x: mouseX - (mouseX - prev.x) * scaleRatio,
        y: mouseY - (mouseY - prev.y) * scaleRatio,
      }));
    }

    setZoom(newZoom);
  };

  // Mouse drag handlers for panning
  const handleMouseDown = (e: React.MouseEvent) => {
    if (isTaggingMode || isCropping) return;
    if (zoom > 1 && e.button === 0) {
      if ((e.target as HTMLElement).closest('button, .face-tag-label, span')) return;
      setIsDragging(true);
      livePanRef.current = null;
      dragStartRef.current = {
        x: e.clientX - pan.x,
        y: e.clientY - pan.y,
      };
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isDragging && zoom > 1) {
      const next = {
        x: e.clientX - dragStartRef.current.x,
        y: e.clientY - dragStartRef.current.y,
      };
      if (stageRef.current) {
        livePanRef.current = next;
        stageRef.current.style.transform = `translate(${next.x}px, ${next.y}px) scale(${zoom})`;
      } else {
        setPan(next);
      }
    }
  };

  const handleMouseUp = () => {
    const live = livePanRef.current;
    livePanRef.current = null;
    if (live) setPan(live);
    setIsDragging(false);
  };

  // Zoom back to fit, or in to 2.5x around the given screen point (double click / double tap).
  // The 'fit' zoom is not always 1 (the saved view mode may fit / fill): 'zoomed in' means clearly past it.
  const baseZoom = () => viewModeZoomRef.current || 1;
  const isZoomedIn = () => zoom > baseZoom() * 1.05;
  const toggleZoomAt = (clientX: number, clientY: number) => {
    if (isZoomedIn()) {
      setZoom(baseZoom());
      setPan({ x: 0, y: 0 });
    } else {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        const mouseX = clientX - (rect.left + rect.width / 2);
        const mouseY = clientY - (rect.top + rect.height / 2);
        setPan({ x: -mouseX * 1.5, y: -mouseY * 1.5 });
      }
      setZoom(Math.max(2.5, baseZoom() * 2.5));
    }
  };

  const lastTouchEndRef = useRef(0);
  const handleDoubleClick = (e: React.MouseEvent) => {
    if (isTaggingMode || isCropping) return;
    // A double tap also makes the browser fire a mouse dblclick afterwards: the touch handler already zoomed, don't undo it.
    if (Date.now() - lastTouchEndRef.current < 800) return;
    if ((e.target as HTMLElement).closest('button, .face-tag-label, span')) return;
    toggleZoomAt(e.clientX, e.clientY);
  };

  // ── Touch gestures (phone / tablet browser): one finger pans a zoomed photo, or swipes sideways to the
  // next / previous photo and down to close; two fingers pinch-zoom; double tap zooms in and out. ──
  const touchRef = useRef<
    | { mode: 'pinch'; d0: number; z0: number; p0: { x: number; y: number }; c0: { x: number; y: number } }
    | { mode: 'one'; x0: number; y0: number; t0: number; p0: { x: number; y: number }; moved: boolean; axis: 'h' | 'v' | null }
    | null
  >(null);
  const lastTapRef = useRef({ t: 0, x: 0, y: 0 });
  const stageTransform = () => `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
  const touchPoint = (t: React.Touch) => {
    const rect = containerRef.current?.getBoundingClientRect();
    return { x: t.clientX - (rect ? rect.left + rect.width / 2 : 0), y: t.clientY - (rect ? rect.top + rect.height / 2 : 0) };
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (isTaggingMode || isCropping) return;
    if (photo.isVideo || (e.target as HTMLElement).closest('button, .face-tag-label, a')) return; // a video has its own touch controls
    if (e.touches.length === 2) {
      const [a, b] = [touchPoint(e.touches[0]), touchPoint(e.touches[1])];
      touchRef.current = {
        mode: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: zoom, p0: { ...pan }, c0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      };
    } else if (e.touches.length === 1) {
      touchRef.current = { mode: 'one', x0: e.touches[0].clientX, y0: e.touches[0].clientY, t0: Date.now(), p0: { ...pan }, moved: false, axis: null };
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const g = touchRef.current;
    if (!g) return;
    if (g.mode === 'pinch' && e.touches.length >= 2) {
      const [a, b] = [touchPoint(e.touches[0]), touchPoint(e.touches[1])];
      const newZoom = Math.min(6, Math.max(baseZoom() * 0.8, g.z0 * (Math.hypot(a.x - b.x, a.y - b.y) / g.d0)));
      const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const ratio = newZoom / g.z0;
      // Keep the point between the fingers under the fingers, and follow them as they move.
      setZoom(newZoom);
      setPan({ x: c.x - (g.c0.x - g.p0.x) * ratio, y: c.y - (g.c0.y - g.p0.y) * ratio });
      return;
    }
    if (g.mode !== 'one' || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - g.x0;
    const dy = e.touches[0].clientY - g.y0;
    if (!g.moved && Math.hypot(dx, dy) < 8) return;
    g.moved = true;
    if (isZoomedIn()) {
      setPan({ x: g.p0.x + dx, y: g.p0.y + dy });
      return;
    }
    if (!g.axis) g.axis = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    // Fit-to-screen: the photo follows the finger, then either flies on to the next one or springs back on release.
    if (g.axis === 'h' && stageRef.current) stageRef.current.style.transform = `translate(${dx}px, 0px) scale(${zoom})`;
    else if (g.axis === 'v' && dy > 0 && stageRef.current) stageRef.current.style.transform = `translate(0px, ${dy}px) scale(${Math.max(0.6, 1 - dy / 900)})`;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    lastTouchEndRef.current = Date.now();
    const g = touchRef.current;
    if (!g) return;
    if (g.mode === 'pinch') {
      if (e.touches.length < 2) {
        touchRef.current = null;
        if (!isZoomedIn()) { setZoom(baseZoom()); setPan({ x: 0, y: 0 }); }
      }
      return;
    }
    touchRef.current = null;
    const t = e.changedTouches[0];
    const dx = t.clientX - g.x0;
    const dy = t.clientY - g.y0;
    const springBack = () => { if (stageRef.current) stageRef.current.style.transform = stageTransform(); };
    if (!g.moved) {
      // A tap. Two close together = double tap.
      const now = Date.now();
      const last = lastTapRef.current;
      if (now - last.t < 320 && Math.hypot(t.clientX - last.x, t.clientY - last.y) < 40) {
        lastTapRef.current = { t: 0, x: 0, y: 0 };
        toggleZoomAt(t.clientX, t.clientY);
      } else {
        lastTapRef.current = { t: now, x: t.clientX, y: t.clientY };
      }
      return;
    }
    if (isZoomedIn()) return;
    const fast = Date.now() - g.t0 < 300;
    if (g.axis === 'h' && (Math.abs(dx) > 80 || (fast && Math.abs(dx) > 35))) {
      springBack();
      if (dx < 0 && hasNext) handleNext();
      else if (dx > 0 && hasPrev) handlePrev();
    } else if (g.axis === 'v' && (dy > 120 || (fast && dy > 50))) {
      onClose();
    } else {
      springBack();
    }
  };

  const handleResetZoom = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  const applyViewMode = (mode: ViewMode) => {
    const img = imgRef.current;
    const box = containerRef.current;
    const target = img && box
      ? zoomForViewMode(mode, { shownW: img.clientWidth, shownH: img.clientHeight, naturalW: img.naturalWidth, boxW: box.clientWidth, boxH: box.clientHeight })
      : 1;
    viewModeZoomRef.current = target;
    setZoom(target);
    setPan({ x: 0, y: 0 });
    livePanRef.current = null;
  };

  const chooseViewMode = (mode: ViewMode) => {
    try { localStorage.setItem('gphotos_lightbox_view_mode', mode); } catch {}
    setViewModeState(mode);
    applyViewMode(mode);
  };

  const handleZoomIn = () => {
    setZoom((prev) => Math.min(6, prev * 1.3));
  };

  const handleZoomOut = () => {
    setZoom((prev) => {
      const next = prev / 1.3;
      if (next < 1.05) {
        setPan({ x: 0, y: 0 });
        return 1;
      }
      return next;
    });
  };

  const handleConfirmFace = async (faceId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const res = await libraryStore.confirmFace(faceId);
    if (res && res.newlyAssignedCount > 0) {
      setScanStatusMessage(`✓ Face verified! 2.5x weighted centroid discovered ${res.newlyAssignedCount} additional photo(s).`);
      setTimeout(() => setScanStatusMessage(null), 4500);
    }
  };

  const handleUnassignFace = (faceId: string, _personName: string, e: React.MouseEvent) => {
    e.stopPropagation();
    libraryStore.unassignFaceFromPerson(faceId);
  };

  // A video has no face boxes to draw, so a person is tagged against the whole frame; the shared
  // reassign dialog then picks/creates the person. Cancelling it drops the placeholder again.
  const handleAddPersonToVideo = () => {
    const w = photo.width || 1000;
    const h = photo.height || 1000;
    try {
      const face = libraryStore.addManualFace(photo.id, { x: 0, y: 0, width: w, height: h }, undefined, w, h);
      setReassignFace({ face, currentPersonName: 'New Person' });
    } catch (err) {
      notifyError('Add person', err);
    }
  };

  const handleDeleteDetection = (faceId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    libraryStore.deleteFaceDetection(faceId);
  };

  // Ignored faces are not shown anywhere on the photo.
  const shownFaces = (photo.faces || []).filter((f) => !isIgnoredFace(f));
  const ignoredCount = (photo.faces?.length || 0) - shownFaces.length;

  const unknownFaceCount = shownFaces.filter((f) => {
    if (!f.personId) return true;
    const person = libraryStore.getState().people.find((p) => p.id === f.personId);
    return !person || /^Person(\s+\d+)?$/i.test(person.name);
  }).length;

  const unconfirmedFaceCount = (photo.faces || []).filter((f) => {
    if (f.isConfirmed || !f.personId) return false;
    const person = libraryStore.getState().people.find((p) => p.id === f.personId);
    return !!person && !/^Person(\s+\d+)?$/i.test(person.name);
  }).length;

  // People panel ordering: known & confirmed first, then known but
  // unconfirmed, then unknown/generic ("Person N") faces last.
  const getFaceSortRank = (face: DetectedFace): number => {
    const person = face.personId ? people.find((p) => p.id === face.personId) : undefined;
    const isKnown = !!person && !/^Person(\s+\d+)?$/i.test(person.name);
    if (!isKnown) return 2;
    return face.isConfirmed ? 0 : 1;
  };

  const handleRemoveUnknownFaces = async () => {
    const { removedCount } = await libraryStore.removeUnknownFacesFromPhoto(photo.id);
    setScanStatusMessage(
      removedCount > 0
        ? `✓ Removed ${removedCount} unknown face${removedCount === 1 ? '' : 's'}. This photo is locked from auto face-scanning until you click Scan Faces again.`
        : 'This photo is now locked from auto face-scanning until you click Scan Faces again.'
    );
    setTimeout(() => setScanStatusMessage(null), 4500);
  };

  const handleRemoveUnconfirmedFaces = async () => {
    const { removedCount } = await libraryStore.removeUnconfirmedFacesFromPhoto(photo.id);
    setScanStatusMessage(
      removedCount > 0
        ? `✓ Removed ${removedCount} unconfirmed face${removedCount === 1 ? '' : 's'}. This photo is locked from auto face-scanning until you click Scan Faces again.`
        : 'This photo is now locked from auto face-scanning until you click Scan Faces again.'
    );
    setTimeout(() => setScanStatusMessage(null), 4500);
  };

  const handleResetUnconfirmedFaces = async () => {
    const { resetCount } = await libraryStore.resetUnconfirmedFacesToUnknown(photo.id);
    setScanStatusMessage(
      resetCount > 0
        ? `✓ Reset ${resetCount} unconfirmed face${resetCount === 1 ? '' : 's'} to unknown.`
        : 'No unconfirmed faces to reset.'
    );
    setTimeout(() => setScanStatusMessage(null), 4500);
  };

  // Escape closes one level at a time, innermost first (a text box being typed in cancels its own edit instead).
  useEscapeLayer(true, () => {
    // Dialogs opened from here are layers of their own (in front of this one); the rest of the ladder covers the inline editors.
    if (showLocationPicker) {
      setShowLocationPicker(false);
    } else if (showAddToAlbumModal) {
      setShowAddToAlbumModal(false);
    } else if (reassignFace) {
      setReassignFace(null);
    } else if (coverPhotoTarget) {
      setCoverPhotoTarget(null);
    } else if (renamePersonState) {
      setRenamePersonState(null);
    } else if (isEditingLocation) {
      setIsEditingLocation(false);
    } else if (isEditingDate) {
      setIsEditingDate(false);
    } else if (isTaggingMode) {
      setIsTaggingMode(false);
      setDrawBox(null);
    } else if (isEditing) {
      setIsEditing(false);
      setEditRotation(0);
      setEditFlipH(false);
      setCropRect(null);
      setIsCropping(false);
    } else {
      onClose();
    }
  }, { unlessTyping: true });

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Do not intercept keystrokes if the user is typing into an input field or textarea
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        (e.target as HTMLElement)?.isContentEditable
      ) {
        return;
      }
      // Ctrl/Cmd/Alt combos (e.g. Ctrl+F, Ctrl+I) must not trigger single-key shortcuts.
      const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

      if (e.key === 'ArrowLeft' && !isTaggingMode) {
        handlePrev();
      } else if (e.key === 'ArrowRight' && !isTaggingMode) {
        handleNext();
      } else if (e.key === 'i' && !hasModifier) {
        setShowInfo((v) => !v);
      } else if (e.key === 'f' && !hasModifier) {
        onToggleFavorite(photo.id);
      }
    };
    // capture: true — see PeopleView's matching Escape handler for why.
    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [
    currentIndex,
    allPhotos,
    photo,
    isTaggingMode,
    showLocationPicker,
    showAddToAlbumModal,
    reassignFace,
    coverPhotoTarget,
    renamePersonState,
    isEditingLocation,
    isEditingDate,
    isEditing,
    onClose,
    onSelectPhoto,
    onToggleFavorite,
  ]);

  const onImageLoad = () => {
    if (imgRef.current) {
      setImgNaturalSize({
        width: imgRef.current.naturalWidth,
        height: imgRef.current.naturalHeight,
      });
    }
  };

  const formattedDate = new Date(photo.dateTaken).toLocaleString(undefined, {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const fileSizeMB = (photo.fileSize / (1024 * 1024)).toFixed(2);

  return (
    <div data-photo-lightbox style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(5, 8, 15, 0.96)',
      backdropFilter: 'blur(12px)',
      zIndex: 1000,
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
    }}>
      {/* Header Bar */}
      <header style={{
        height: isMobile ? 'auto' : '60px',
        minHeight: '60px',
        flexShrink: 0,
        padding: isMobile ? '6px 12px' : '0 20px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderBottom: '1px solid var(--border-subtle)',
        backgroundColor: 'rgba(15, 23, 42, 0.6)',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: isMobile ? '8px' : '16px', minWidth: 0, flex: 1 }}>
          <button className="btn btn-ghost btn-icon" onClick={onClose} title="Close (Esc)" style={{ flexShrink: 0 }}>
            <X size={20} />
          </button>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: isMobile ? 'wrap' : 'nowrap' }}>
              <span style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)', ...(isMobile ? { maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } : {}) }}>
                {photo.fileName}
              </span>
              {photo.isVideo && (
                <span style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '11px',
                  padding: '2px 8px',
                  borderRadius: 'var(--radius-full)',
                  backgroundColor: 'rgba(99, 102, 241, 0.2)',
                  color: '#a5b4fc',
                  border: '1px solid rgba(99, 102, 241, 0.4)',
                  fontWeight: 700,
                }}>
                  <PlayCircle size={12} />
                  Video{photo.videoDurationSec ? ` · ${Math.floor(photo.videoDurationSec / 60)}:${String(Math.round(photo.videoDurationSec % 60)).padStart(2, '0')}` : ''}
                </span>
              )}
              {isBrowserMode() && !photo.isVideo && (
                <button
                  onClick={toggleQuality}
                  title={fallbackToThumbnail ? 'Showing the cached preview — tap to load the full-resolution photo' : 'Showing the full-resolution photo — tap to use the lighter cached preview'}
                  aria-label={fallbackToThumbnail ? 'Cached preview. Tap for full resolution' : 'Full resolution. Tap for cached preview'}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', fontWeight: 700, padding: '5px 10px', minHeight: '30px', borderRadius: 'var(--radius-full)', cursor: 'pointer', color: fallbackToThumbnail ? '#fbbf24' : '#34d399', backgroundColor: fallbackToThumbnail ? 'rgba(245, 158, 11, 0.15)' : 'rgba(16, 185, 129, 0.15)', border: fallbackToThumbnail ? '1px solid rgba(245, 158, 11, 0.45)' : '1px solid rgba(16, 185, 129, 0.45)' }}
                >
                  {fallbackToThumbnail ? <CloudOff size={13} /> : <Cloud size={13} />}
                  {fallbackToThumbnail ? 'Preview' : 'Full-res'}
                </button>
              )}
              {photo.isVirtual && (
                <>
                  <span style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '11px',
                    padding: '2px 8px',
                    borderRadius: 'var(--radius-full)',
                    backgroundColor: 'rgba(6, 182, 212, 0.2)',
                    color: 'var(--accent-cyan)',
                    border: '1px solid rgba(6, 182, 212, 0.4)',
                    fontWeight: 600,
                  }}>
                    <HardDrive size={11} />
                    {photo.storageName || 'Network Mirror'}
                  </span>

                  {isOriginalAvailable ? (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        fontSize: '11px',
                        padding: '2px 8px',
                        borderRadius: 'var(--radius-full)',
                        backgroundColor: 'rgba(16, 185, 129, 0.2)',
                        color: '#34d399',
                        border: '1px solid rgba(16, 185, 129, 0.4)',
                        fontWeight: 700,
                      }}
                      title={`Original source connected from: ${photo.originalRemotePath}`}
                    >
                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#10b981' }} />
                      {fallbackToThumbnail && isBrowserMode() ? 'Original available' : 'Original Full-Res'}
                    </span>
                  ) : (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '5px',
                        fontSize: '11px',
                        padding: '2px 8px',
                        borderRadius: 'var(--radius-full)',
                        backgroundColor: 'rgba(245, 158, 11, 0.2)',
                        color: '#fbbf24',
                        border: '1px solid rgba(245, 158, 11, 0.4)',
                        fontWeight: 600,
                      }}
                      title="Network storage source is offline or disconnected. Viewing local 500px mirror cache."
                    >
                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#f59e0b' }} />
                      Offline Mirror
                    </span>
                  )}
                </>
              )}
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              {currentIndex + 1} of {allPhotos.length}
            </div>
          </div>
        </div>

        {/* On mobile this whole action row (Rotate, View Full Res/Cached,
            Edit, Scan Faces, Tag Manually, Show/Hide Faces, Add to Album,
            Favorite, Info — up to 9 buttons) would either overflow the
            60px-tall header horizontally or need to wrap into several extra
            rows, since none of these fixed-height/no-wrap buttons shrink.
            None of the buttons below are touched — only where this
            container renders changes: inline in the header on desktop, or
            collapsed into a dropdown panel toggled by a single icon button
            on mobile. */}
        <div style={isMobile ? (
          showMobileActions
            ? {
                position: 'fixed',
                top: 'calc(60px + env(safe-area-inset-top, 0px) + 6px)',
                right: '8px',
                zIndex: 70,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                gap: '6px',
                padding: '10px',
                maxWidth: '85vw',
                maxHeight: '70vh',
                overflowY: 'auto',
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                borderRadius: 'var(--radius-md)',
                boxShadow: '0 12px 32px rgba(0, 0, 0, 0.45)',
              }
            : { display: 'none' }
        ) : { display: 'flex', alignItems: 'center', gap: '8px' }}>
          {/* Quick Rotate button (rotates photo or local HEIC thumbnail) — not for a video */}
          {!photo.isVideo && (
            <button
              className="btn btn-ghost btn-icon"
              onClick={handleQuickRotate}
              title="Rotate photo 90° clockwise"
            >
              <RotateCw size={18} />
            </button>
          )}

          {/* Cached thumbnail <-> OneDrive full-resolution toggle. Defaults to
              the cached thumbnail for OneDrive-backed photos (see the reset
              effect above) so browsing through the lightbox doesn't hydrate
              every file it passes over — this lets the user explicitly ask
              for the real full-resolution original when they need it, and
              releases it again once they move on or switch back. */}
          {isOneDriveBacked && isOriginalAvailable && (
            <button
              className={`btn btn-icon ${fallbackToThumbnail ? 'btn-ghost' : 'btn-secondary'}`}
              onClick={() => {
                session.preview = !fallbackToThumbnail;
                setFallbackToThumbnail(session.preview);
              }}
              title={
                fallbackToThumbnail
                  ? 'Showing cached thumbnail (tap to load the full-resolution OneDrive original)'
                  : 'Showing full-resolution OneDrive original (tap to switch back to the cached thumbnail)'
              }
            >
              {fallbackToThumbnail ? <Cloud size={18} /> : <CloudOff size={18} />}
            </button>
          )}

          {shownFaces.length > 0 && (
            <button
              className={`btn btn-icon ${showFaces ? 'btn-secondary' : 'btn-ghost'}`}
              onClick={toggleShowFaces}
              title={showFaces ? 'Hide face tag overlays' : 'Show face tag overlays'}
            >
              {showFaces ? <Eye size={18} /> : <EyeOff size={18} />}
            </button>
          )}

          {/* Edit photo button (available when local or online source, or virtual mirror) —
              never for a video: rotate/crop/flip don't apply to a video file. */}
          {!photo.isVideo && (!photo.isVirtual || isOriginalAvailable || isHeic) && (
            <button
              className={`btn btn-icon ${isEditing ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => {
                if (!isEditing && !canEditNow) return;
                setIsEditing(!isEditing);
                if (isEditing) {
                  setEditRotation(0);
                  setEditFlipH(false);
                  setCropRect(null);
                  setIsCropping(false);
                }
              }}
              disabled={!isEditing && !canEditNow}
              style={{ opacity: !isEditing && !canEditNow ? 0.5 : 1 }}
              title={
                isEditing
                  ? 'Exit photo editor'
                  : canEditNow
                    ? 'Edit photo (crop, rotate, flip)'
                    : 'Waiting for the full-resolution photo to finish loading before editing…'
              }
            >
              <Edit2 size={18} />
            </button>
          )}

          {/* 1. Run face detection for current photo */}
          <button
            className="btn btn-icon btn-ghost"
            onClick={handleScanFacesInPhoto}
            disabled={isScanningSinglePhoto || (photo.isVirtual && isOriginalAvailable === false)}
            title={
              photo.isVirtual && isOriginalAvailable === false
                ? 'Scan Faces — storage unavailable, reconnect to detect faces'
                : isScanningSinglePhoto
                ? 'Scanning faces in this photo...'
                : 'Scan faces in this photo (AI face detection)'
            }
          >
            <Sparkles size={18} color="#c084fc" className={isScanningSinglePhoto ? 'animate-spin' : ''} />
          </button>

          {/* Remove Unknown / Remove Unconfirmed / Reset Unconfirmed live in the
              People panel (right side) next to the face list they act on, not here */}

          {/* 2. Tag face manually — not for a video */}
          {!photo.isVideo && (
            <button
              className={`btn btn-icon ${isTaggingMode ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => {
                setIsTaggingMode(!isTaggingMode);
                setDrawBox(null);
              }}
              title={isTaggingMode ? 'Cancel manual tagging' : 'Manually tag a person by drawing a box on the photo'}
            >
              <Crop size={18} />
            </button>
          )}

          <button
            className="btn btn-ghost btn-icon"
            onClick={() => setShowAddToAlbumModal(true)}
            title="Add photo to an album"
          >
            <FolderPlus size={18} />
          </button>

          <button
            className="btn btn-ghost btn-icon"
            onClick={() => onToggleFavorite(photo.id)}
            style={{ color: photo.isFavorite ? 'var(--accent-rose)' : undefined }}
            title={photo.isFavorite ? 'Remove from favorites (F)' : 'Add to favorites (F)'}
          >
            <Heart size={18} fill={photo.isFavorite ? 'currentColor' : 'none'} />
          </button>

          <button
            className="btn btn-ghost btn-icon"
            onClick={handleDeletePhoto}
            disabled={deletingPhoto}
            style={{ color: '#ef4444' }}
            title="Permanently delete this photo from disk"
          >
            <Trash2 size={18} />
          </button>

          <button
            className={`btn btn-icon ${showInfo ? 'btn-secondary' : 'btn-ghost'}`}
            onClick={() => setShowInfo(!showInfo)}
            title={showInfo ? 'Hide photo info panel (I)' : 'Show photo info panel (I)'}
          >
            <Info size={18} />
          </button>
        </div>

        {isBrowserMode() && (
          <button
            className="btn btn-icon btn-ghost"
            onClick={handleDownload}
            disabled={downloading}
            title="Download the original to this device"
            aria-label="Download"
            style={{ width: '38px', height: '38px', flexShrink: 0 }}
          >
            <Download size={20} />
          </button>
        )}

        {isMobile && (
          <>
            <button
              className={`btn btn-icon ${showMobileActions ? 'btn-secondary' : 'btn-ghost'}`}
              onClick={() => setShowMobileActions((v) => !v)}
              style={{ width: '38px', height: '38px' }}
              title="More actions"
              aria-expanded={showMobileActions}
            >
              <MoreVertical size={22} />
            </button>
            {showMobileActions && (
              <div
                onClick={() => setShowMobileActions(false)}
                style={{ position: 'fixed', inset: 0, zIndex: 65 }}
              />
            )}
          </>
        )}
      </header>

      {/* Main Content Area */}
      <div style={{ flex: 1, display: 'flex', position: 'relative', overflow: 'hidden' }}>
        {/* Navigation Arrows */}
        {hasPrev && (
          <button
            onClick={handlePrev}
            style={{
              position: 'absolute',
              left: '20px',
              top: '50%',
              transform: 'translateY(-50%)',
              zIndex: 10,
              background: 'rgba(15, 23, 42, 0.75)',
              backdropFilter: 'blur(8px)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-full)',
              width: '48px',
              height: '48px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'white',
              cursor: 'pointer',
              transition: 'all var(--transition-fast)',
              boxShadow: '0 4px 16px rgba(0, 0, 0, 0.5)',
            }}
          >
            <ChevronLeft size={28} />
          </button>
        )}

        {hasNext && (
          <button
            onClick={handleNext}
            style={{
              position: 'absolute',
              right: showInfo ? '380px' : '20px',
              top: '50%',
              transform: 'translateY(-50%)',
              zIndex: 10,
              background: 'rgba(15, 23, 42, 0.75)',
              backdropFilter: 'blur(8px)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-full)',
              width: '48px',
              height: '48px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'white',
              cursor: 'pointer',
              transition: 'all var(--transition-fast)',
              boxShadow: '0 4px 16px rgba(0, 0, 0, 0.5)',
            }}
          >
            <ChevronRight size={28} />
          </button>
        )}

        {/* Center Image Container with Mouse Wheel Zoom & Pan */}
        <div
          ref={containerRef}
          onWheel={handleWheel}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onDoubleClick={handleDoubleClick}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchEnd}
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            position: 'relative',
            overflow: 'hidden',
            // The page must not scroll / zoom / pull-to-refresh under a finger on the photo: the gestures above own it.
            touchAction: photo.isVideo ? 'manipulation' : 'none',
            cursor: isTaggingMode ? 'crosshair' : (zoom > 1 ? (isDragging ? 'grabbing' : 'grab') : 'default'),
            userSelect: 'none',
          }}
        >
          {/* Floating Mode Pill / Status Alerts */}
          {isTaggingMode && (
            <div
              style={{
                position: 'absolute',
                top: '20px',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 70,
                backgroundColor: 'rgba(2, 132, 199, 0.95)',
                color: 'white',
                backdropFilter: 'blur(8px)',
                padding: '8px 20px',
                borderRadius: 'var(--radius-full)',
                boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                fontSize: '0.85rem',
                fontWeight: 600,
              }}
            >
              <Crop size={16} />
              <span>Click and drag a box around a face to tag someone</span>
              <button
                className="btn btn-ghost"
                style={{ padding: '2px 8px', fontSize: '0.75rem', color: 'white', border: '1px solid rgba(255,255,255,0.4)', height: '24px' }}
                onClick={() => {
                  setIsTaggingMode(false);
                  setDrawBox(null);
                }}
              >
                Cancel (Esc)
              </button>
            </div>
          )}

          {scanStatusMessage && (
            <div
              style={{
                position: 'absolute',
                top: '20px',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 70,
                backgroundColor: 'rgba(15, 23, 42, 0.92)',
                color: 'white',
                backdropFilter: 'blur(8px)',
                border: '1px solid var(--border-subtle)',
                padding: '8px 20px',
                borderRadius: 'var(--radius-full)',
                boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                fontSize: '0.85rem',
                fontWeight: 600,
              }}
            >
              <Sparkles size={16} color="var(--accent-primary)" className={isScanningSinglePhoto ? 'animate-spin' : ''} />
              <span>{scanStatusMessage}</span>
            </div>
          )}

          {/* Centered Asynchronous Loading Indicator */}
          {!photo.isVideo && !isLightboxImgLoaded && !lightboxImgError && (
            <div
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                zIndex: 40,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '12px',
                padding: '16px 24px',
                borderRadius: 'var(--radius-lg)',
                backgroundColor: 'rgba(15, 23, 42, 0.85)',
                backdropFilter: 'blur(8px)',
                boxShadow: '0 8px 32px rgba(0,0,0,0.6)',
                pointerEvents: 'none',
              }}
            >
              <Sparkles size={24} color="var(--accent-primary)" className="animate-spin" />
              <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: 500 }}>
                Loading preview...
              </span>
            </div>
          )}

          {/* Graceful Fallback if preview fails or times out */}
          {lightboxImgError && (
            <div
              style={{
                position: 'absolute',
                top: '50%',
                left: '50%',
                transform: 'translate(-50%, -50%)',
                zIndex: 40,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '12px',
                padding: '24px 32px',
                borderRadius: 'var(--radius-lg)',
                backgroundColor: 'rgba(15, 23, 42, 0.95)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
                textAlign: 'center',
              }}
            >
              <AlertCircle size={32} color="var(--accent-rose)" />
              <span style={{ fontSize: '0.95rem', color: 'var(--text-primary)', fontWeight: 600 }}>
                Photo Preview Unavailable
              </span>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', maxWidth: '280px' }}>
                The storage drive or network location may be offline or taking too long.
              </span>
            </div>
          )}

          {/* A video plays in its own simple element — none of the pan/zoom/crop/face-overlay
              machinery below applies to it (see docs/FEATURE_VIDEO_LIBRARY_SUPPORT.md §2.6). */}
          {photo.isVideo && videoFailed && (
            <div style={{ color: 'var(--text-muted)', textAlign: 'center', maxWidth: 360, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ fontWeight: 700, color: 'white' }}>This video can't be played right now</span>
              <span style={{ fontSize: '0.8rem' }}>Videos are streamed from their original storage, which is offline or unreachable. Only photo previews are kept on this PC. Bring the storage online and reopen the video.</span>
            </div>
          )}
          {photo.isVideo && !videoFailed && (
            <video
              onError={() => setVideoFailed(true)}
              src={videoSrc}
              controls
              autoPlay
              playsInline
              style={{
                maxWidth: '100%',
                maxHeight: 'calc(100vh - 120px)',
                borderRadius: 'var(--radius-sm)',
                boxShadow: '0 16px 48px rgba(0, 0, 0, 0.7)',
                display: 'block',
                backgroundColor: '#000',
              }}
            />
          )}

          {/* Transformed Stage holding BOTH Image and Face Overlays in lockstep */}
          {!photo.isVideo && (
          <div
            ref={stageRef}
            style={{
              position: 'relative',
              display: 'inline-block',
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
              transition: isDragging ? 'none' : 'transform 0.08s ease-out',
            }}
          >
            {/* Immediate blur thumbnail placeholder while high-res original loads */}
            {!isLightboxImgLoaded && !lightboxImgError && (
              <img
                src={getLocalPhotoUrl(photo.thumbnailPath || photo.filePath, undefined, false, 500)}
                alt={photo.fileName}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  borderRadius: 'var(--radius-sm)',
                  display: 'block',
                  filter: 'blur(3px)',
                  opacity: 0.7,
                  pointerEvents: 'none',
                  transform: `rotate(${editRotation}deg) ${editFlipH ? 'scaleX(-1)' : ''}`,
                }}
              />
            )}

            <img
              ref={imgRef}
              crossOrigin="anonymous"
              src={getLocalPhotoUrl(
                photo.filePath,
                photo.originalRemotePath,
                (isOriginalAvailable !== false) && !fallbackToThumbnail,
                ((isOriginalAvailable !== false) && !fallbackToThumbnail) ? 0 : 1600
              )}
              alt={photo.fileName}
              decoding="async"
              onLoad={() => {
                setIsLightboxImgLoaded(true);
                onImageLoad();
                applyViewMode(viewMode);
                // The rotated pixels are on screen now: the part of the CSS preview that they already contain
                // must go, or the picture would be rotated twice.
                const st = rotateStateRef.current;
                if (st.applied !== 0) {
                  const applied = st.applied;
                  st.applied = 0;
                  setEditRotation((r) => (r - applied + 360) % 360);
                }
              }}
              onError={() => {
                if (isOriginalAvailable !== false && !fallbackToThumbnail && photo.isVirtual) {
                  // If high-res original remote load fails, fall back to local cached mirror thumbnail
                  setFallbackToThumbnail(true);
                } else {
                  setLightboxImgError(true);
                  setIsLightboxImgLoaded(false);
                }
              }}
              draggable={false}
              style={{
                maxWidth: '100%',
                maxHeight: 'calc(100vh - 120px)',
                objectFit: 'contain',
                borderRadius: 'var(--radius-sm)',
                boxShadow: '0 16px 48px rgba(0, 0, 0, 0.7)',
                display: 'block',
                pointerEvents: 'none',
                opacity: isLightboxImgLoaded ? 1 : 0,
                transition: 'opacity 0.2s ease-out, transform 0.15s ease-out',
                transform: `rotate(${editRotation}deg) ${editFlipH ? 'scaleX(-1)' : ''}`,
              }}
            />

            {/* Manual Face Tagging Interactive Overlay */}
            {isTaggingMode && (
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  cursor: 'crosshair',
                  zIndex: 60,
                  userSelect: 'none',
                  touchAction: 'none',
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  try {
                    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                  } catch {}
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = (e.clientX - rect.left) / zoom;
                  const y = (e.clientY - rect.top) / zoom;
                  setDrawBox({ startX: x, startY: y, currentX: x, currentY: y });
                }}
                onPointerMove={(e) => {
                  if (!drawBox) return;
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const x = (e.clientX - rect.left) / zoom;
                  const y = (e.clientY - rect.top) / zoom;
                  setDrawBox({ ...drawBox, currentX: x, currentY: y });
                }}
                onPointerUp={async (e) => {
                  try {
                    (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId);
                  } catch {}
                  if (!drawBox || !imgRef.current) {
                    setDrawBox(null);
                    return;
                  }
                  e.stopPropagation();
                  const minX = Math.min(drawBox.startX, drawBox.currentX);
                  const minY = Math.min(drawBox.startY, drawBox.currentY);
                  const w = Math.abs(drawBox.currentX - drawBox.startX);
                  const h = Math.abs(drawBox.currentY - drawBox.startY);
                  setDrawBox(null);

                  if (w > 10 && h > 10) {
                    // photo.width/height (true full-resolution EXIF dimensions)
                    // must win here, not whatever's currently rendered — a
                    // OneDrive-backed photo can be showing its small cached
                    // thumbnail (fallbackToThumbnail), whose natural size has
                    // nothing to do with the coordinate space
                    // computeDescriptorForRegion decodes server-side (always
                    // the true full-res source). Getting this wrong doesn't
                    // just mis-draw a box, it crops the wrong region of the
                    // real photo for the descriptor. clientWidth/Height (the
                    // rendered CSS box) is unaffected either way, since a
                    // browser scales any loaded image to fit its layout box.
                    const natW = photo.width || imgNaturalSize?.width || imgRef.current.naturalWidth || imgRef.current.clientWidth || 500;
                    const natH = photo.height || imgNaturalSize?.height || imgRef.current.naturalHeight || imgRef.current.clientHeight || 500;
                    const clientW = imgRef.current.clientWidth || 1;
                    const clientH = imgRef.current.clientHeight || 1;

                    const scaleX = natW / clientW;
                    const scaleY = natH / clientH;

                    const box = {
                      x: Math.max(0, Math.round(minX * scaleX)),
                      y: Math.max(0, Math.round(minY * scaleY)),
                      width: Math.min(natW, Math.round(w * scaleX)),
                      height: Math.min(natH, Math.round(h * scaleY)),
                    };

                    let descriptor: number[] | undefined;
                    try {
                      const sourceFilePath = photo.isVirtual ? (photo.originalRemotePath || photo.filePath) : photo.filePath;
                      const result = await window.electronAPI?.computeDescriptorForRegion?.(sourceFilePath, box);
                      descriptor = result?.descriptor;
                    } catch (err) {
                      notify('warning', 'The face was tagged, but its recognition data could not be computed, so it will not help match other photos.', err instanceof Error ? err.message : undefined);
                    }

                    try {
                      const newFace = libraryStore.addManualFace(
                        photo.id,
                        box,
                        descriptor,
                        natW,
                        natH
                      );
                      setIsTaggingMode(false);
                      setShowFaces(true);
                      setReassignFace({
                        face: newFace,
                        currentPersonName: 'New Face',
                      });
                    } catch (err) {
                      notifyError('Tag face', err);
                    }
                  } else {
                    setScanStatusMessage('Click and drag across the face to create a box');
                    setTimeout(() => setScanStatusMessage(null), 3000);
                  }
                }}
              >
                {drawBox && (
                  <div
                    style={{
                      position: 'absolute',
                      left: `${Math.min(drawBox.startX, drawBox.currentX)}px`,
                      top: `${Math.min(drawBox.startY, drawBox.currentY)}px`,
                      width: `${Math.abs(drawBox.currentX - drawBox.startX)}px`,
                      height: `${Math.abs(drawBox.currentY - drawBox.startY)}px`,
                      border: '2px dashed #38bdf8',
                      backgroundColor: 'rgba(56, 189, 248, 0.25)',
                      borderRadius: '4px',
                      boxShadow: '0 0 12px rgba(56, 189, 248, 0.6)',
                      pointerEvents: 'none',
                    }}
                  >
                    <div
                      style={{
                        position: 'absolute',
                        top: '-24px',
                        left: 0,
                        background: '#0284c7',
                        color: 'white',
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '2px 6px',
                        borderRadius: '4px',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      New Face Selection
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Crop Frame — PowerPoint-style: a persistent handled frame, drag its body to
                move it, drag any corner/edge handle to resize it. Replaces the old
                draw-a-box-from-scratch overlay (which also conflicted with photo panning). */}
            {isCropping && cropRect && imgRef.current && (() => {
              const boxW = imgRef.current!.clientWidth || 0;
              const boxH = imgRef.current!.clientHeight || 0;
              const sel = {
                left: cropRect.x * boxW,
                top: cropRect.y * boxH,
                width: cropRect.width * boxW,
                height: cropRect.height * boxH,
              };
              const MIN = 0.04; // smallest allowed crop dimension, normalized 0-1

              const beginDrag = (mode: CropDragMode) => (e: React.PointerEvent) => {
                e.stopPropagation();
                try { (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId); } catch {}
                setCropDrag({ mode, startX: e.clientX, startY: e.clientY, startRect: cropRect });
              };
              const onDragMove = (e: React.PointerEvent) => {
                if (!cropDrag) return;
                e.stopPropagation();
                const dxN = (e.clientX - cropDrag.startX) / (boxW * zoom || 1);
                const dyN = (e.clientY - cropDrag.startY) / (boxH * zoom || 1);
                setCropRect(computeCropDragRect(cropDrag.mode, cropDrag.startRect, dxN, dyN, MIN));
              };
              const endDrag = (e: React.PointerEvent) => {
                try { (e.currentTarget as HTMLDivElement).releasePointerCapture(e.pointerId); } catch {}
                setCropDrag(null);
              };

              const handles: Array<{ mode: CropDragMode; cursor: string; left: number; top: number }> = [
                { mode: 'nw', cursor: 'nwse-resize', left: sel.left, top: sel.top },
                { mode: 'n', cursor: 'ns-resize', left: sel.left + sel.width / 2, top: sel.top },
                { mode: 'ne', cursor: 'nesw-resize', left: sel.left + sel.width, top: sel.top },
                { mode: 'e', cursor: 'ew-resize', left: sel.left + sel.width, top: sel.top + sel.height / 2 },
                { mode: 'se', cursor: 'nwse-resize', left: sel.left + sel.width, top: sel.top + sel.height },
                { mode: 's', cursor: 'ns-resize', left: sel.left + sel.width / 2, top: sel.top + sel.height },
                { mode: 'sw', cursor: 'nesw-resize', left: sel.left, top: sel.top + sel.height },
                { mode: 'w', cursor: 'ew-resize', left: sel.left, top: sel.top + sel.height / 2 },
              ];

              return (
                <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', zIndex: 65 }}>
                  {/* Dimmed mask outside the crop rect */}
                  <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: `${sel.top}px`, backgroundColor: 'rgba(0,0,0,0.55)', pointerEvents: 'none' }} />
                  <div style={{ position: 'absolute', top: `${sel.top + sel.height}px`, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.55)', pointerEvents: 'none' }} />
                  <div style={{ position: 'absolute', top: `${sel.top}px`, left: 0, width: `${sel.left}px`, height: `${sel.height}px`, backgroundColor: 'rgba(0,0,0,0.55)', pointerEvents: 'none' }} />
                  <div style={{ position: 'absolute', top: `${sel.top}px`, left: `${sel.left + sel.width}px`, right: 0, height: `${sel.height}px`, backgroundColor: 'rgba(0,0,0,0.55)', pointerEvents: 'none' }} />

                  {/* Frame body — drag to move */}
                  <div
                    onPointerDown={beginDrag('move')}
                    onPointerMove={onDragMove}
                    onPointerUp={endDrag}
                    title="Drag to move the crop area"
                    style={{
                      position: 'absolute',
                      left: `${sel.left}px`,
                      top: `${sel.top}px`,
                      width: `${sel.width}px`,
                      height: `${sel.height}px`,
                      border: '2px solid #f59e0b',
                      boxShadow: '0 0 0 1px rgba(0,0,0,0.4)',
                      cursor: 'move',
                      touchAction: 'none',
                    }}
                  />

                  {/* Corner/edge handles — drag to resize */}
                  {handles.map((h) => (
                    <div
                      key={h.mode}
                      onPointerDown={beginDrag(h.mode)}
                      onPointerMove={onDragMove}
                      onPointerUp={endDrag}
                      title="Drag to resize the crop area"
                      style={{
                        position: 'absolute',
                        left: `${h.left}px`,
                        top: `${h.top}px`,
                        width: '14px',
                        height: '14px',
                        borderRadius: '50%',
                        backgroundColor: '#f59e0b',
                        border: '2px solid white',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.6)',
                        transform: 'translate(-50%, -50%)',
                        cursor: h.cursor,
                        touchAction: 'none',
                      }}
                    />
                  ))}
                </div>
              );
            })()}

            {/* Face Bounding Box Overlays (Locked to transformed stage) */}
            {showFaces && imgRef.current && (
              shownFaces.map((face) => {
                // A detection without a bounding box can't be drawn (and would throw below).
                if (!face.box) return null;
                const imgElem = imgRef.current!;
                const natural = imgNaturalSize || {
                  width: imgElem.naturalWidth || photo.width || 500,
                  height: imgElem.naturalHeight || photo.height || 500,
                };
                const norm = getFaceNormalizedCoords(face, photo, natural);

                const left = norm.x * imgElem.clientWidth;
                const top = norm.y * imgElem.clientHeight;
                const width = norm.width * imgElem.clientWidth;
                const height = norm.height * imgElem.clientHeight;

                const person = people.find((p) => p.id === face.personId);
                const personName = person ? person.name : 'Unknown Person';

                // Counter-scale label gently so it remains legible without occluding faces at high zoom
                const labelScale = 1 / Math.min(Math.max(zoom * 0.75, 1), 2.2);

                // Hovering a face box, its name label, or its chip in the People panel
                // hides every other marker so the face underneath and its label are
                // fully visible, unobstructed by neighbors — and highlights this one,
                // since a person chip hover has no native CSS :hover on the marker itself.
                const isDimmedByHover = hoveredFaceId !== null && hoveredFaceId !== face.id;
                const isHighlighted = hoveredFaceId === face.id;
                // Came into the lightbox from this person's page — mark their face in this photo
                // with a persistent, distinct (amber, not the hover blue) highlight so it's never
                // lost among the photo's other faces.
                const isFromPerson = !!highlightPersonId && face.personId === highlightPersonId;

                return (
                  <div
                    key={face.id}
                    className="face-box-overlay"
                    onMouseDown={(e) => { markerDownRef.current = { x: e.clientX, y: e.clientY }; }}
                    onClick={(e) => {
                      // Default action of a face marker: assign / reassign the person. A drag-pan that started on the box is not a click.
                      const d = markerDownRef.current;
                      if (isTaggingMode || (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4)) return;
                      e.stopPropagation();
                      setReassignFace({ face, currentPersonName: personName });
                    }}
                    onMouseEnter={() => setHoveredFaceId(face.id)}
                    onMouseLeave={() => setHoveredFaceId((prev) => (prev === face.id ? null : prev))}
                    style={{
                      left: `${left}px`,
                      top: `${top}px`,
                      width: `${width}px`,
                      height: `${height}px`,
                      opacity: isDimmedByHover ? 0 : 1,
                      pointerEvents: isDimmedByHover ? 'none' : undefined,
                      ...(isFromPerson
                        ? {
                            borderColor: '#f59e0b',
                            borderWidth: '3px',
                            background: 'rgba(245, 158, 11, 0.2)',
                            boxShadow: '0 0 14px rgba(245, 158, 11, 0.65)',
                          }
                        : null),
                      ...(isHighlighted
                        ? {
                            borderColor: '#60a5fa',
                            background: 'rgba(59, 130, 246, 0.28)',
                            boxShadow: '0 0 12px rgba(59, 130, 246, 0.5)',
                          }
                        : null),
                    }}
                  >
                    <div
                      className="face-tag-label"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        pointerEvents: 'auto',
                        transform: `translateX(-50%) scale(${labelScale})`,
                        transformOrigin: 'top center',
                      }}
                    >
                      <span
                        onClick={(e) => {
                          e.stopPropagation();
                          if (face.personId && onNavigateToPerson) {
                            onNavigateToPerson(face.personId);
                          }
                        }}
                        style={{ cursor: face.personId ? 'pointer' : 'default', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                      >
                        <span>{face.isConfirmed ? `✓ ${personName}` : personName}</span>
                        {face.dominantExpression && <span>{getExpressionEmoji(face.dominantExpression)}</span>}
                      </span>
                      <div style={{ display: 'inline-flex', gap: '4px', marginLeft: '4px' }}>
                        <span
                          onClick={(e) => handleConfirmFace(face.id, e)}
                          title={face.isConfirmed ? 'Verified Correct' : 'Confirm Correct Person'}
                          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                        >
                          <CheckCircle2 size={13} color={face.isConfirmed ? '#10b981' : '#94a3b8'} />
                        </span>
                        {face.personId && (
                          <span
                            onClick={(e) => handleUnassignFace(face.id, personName, e)}
                            title={`Wrong Person (Remove from ${personName})`}
                            style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                          >
                            <UserX size={13} color="#f59e0b" />
                          </span>
                        )}
                        {face.personId && (
                          <span
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenamePersonState({ personId: face.personId!, currentName: personName });
                            }}
                            title={`Rename "${personName}" across all photos`}
                            style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                          >
                            <Edit2 size={13} color="#38bdf8" />
                          </span>
                        )}
                        <span
                          onClick={(e) => {
                            e.stopPropagation();
                            setReassignFace({ face, currentPersonName: personName });
                          }}
                          title={`Not ${personName}? Reassign to someone else (e.g. Monika)...`}
                          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                        >
                          <UserCheck size={13} color="#3b82f6" />
                        </span>
                        <span
                          onClick={(e) => { e.stopPropagation(); libraryStore.ignoreFaces([face.id]); }}
                          title="Ignore this face: hide it and never use it for recognition"
                          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                        >
                          <Ban size={13} color="#94a3b8" />
                        </span>
                        <span
                          onClick={(e) => handleDeleteDetection(face.id, e)}
                          title="Delete Face Detection Completely"
                          style={{ cursor: 'pointer', display: 'flex', alignItems: 'center' }}
                        >
                          <Trash2 size={13} color="#f43f5e" />
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
          )}

          {/* Floating Photo Editing Toolbar */}
          {isEditing && !photo.isVideo && (
            <div
              style={{
                position: 'absolute',
                bottom: '72px',
                left: '50%',
                transform: 'translateX(-50%)',
                zIndex: 40,
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '8px 16px',
                backgroundColor: 'rgba(15, 23, 42, 0.95)',
                border: '1px solid var(--accent-primary)',
                borderRadius: 'var(--radius-full)',
                boxShadow: '0 12px 36px rgba(0, 0, 0, 0.8)',
                backdropFilter: 'blur(16px)',
              }}
            >
              <button
                className="btn btn-secondary"
                onClick={() => setEditRotation((r) => (r - 90 + 360) % 360)}
                style={{ fontSize: '0.8rem', gap: '6px', padding: '6px 12px' }}
                title="Rotate 90° Left"
              >
                <RotateCcw size={15} />
                <span>-90°</span>
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => setEditRotation((r) => (r + 90) % 360)}
                style={{ fontSize: '0.8rem', gap: '6px', padding: '6px 12px' }}
                title="Rotate 90° Right"
              >
                <RotateCw size={15} />
                <span>+90°</span>
              </button>
              <button
                className={`btn ${editFlipH ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => setEditFlipH(!editFlipH)}
                style={{ fontSize: '0.8rem', gap: '6px', padding: '6px 12px' }}
                title="Flip Horizontal"
              >
                <Scissors size={15} />
                <span>Flip</span>
              </button>
              <button
                className={`btn ${isCropping ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => {
                  if (editRotation % 180 !== 0) return;
                  setIsTaggingMode(false);
                  setDrawBox(null);
                  setIsCropping((v) => {
                    const next = !v;
                    // Turning crop on for the first time: seed a centered frame (inset 8%)
                    // rather than nothing, so handles are immediately there to drag — like
                    // opening the crop tool in PowerPoint.
                    if (next && !cropRect) setCropRect({ x: 0.08, y: 0.08, width: 0.84, height: 0.84 });
                    return next;
                  });
                }}
                disabled={editRotation % 180 !== 0}
                style={{ fontSize: '0.8rem', gap: '6px', padding: '6px 12px', opacity: editRotation % 180 !== 0 ? 0.5 : 1 }}
                title={
                  editRotation % 180 !== 0
                    ? 'Save or undo the 90°/270° rotation before cropping'
                    : 'Drag the frame to move it, or a handle to resize it'
                }
              >
                <Frame size={15} />
                <span>{cropRect ? 'Crop Set' : 'Crop'}</span>
              </button>
              {cropRect && (
                <button
                  className="btn btn-ghost"
                  onClick={() => {
                    setCropRect(null);
                    setIsCropping(false);
                  }}
                  style={{ fontSize: '0.8rem', padding: '6px 10px' }}
                  title="Clear crop selection"
                >
                  Clear Crop
                </button>
              )}
              <div style={{ width: '1px', height: '20px', backgroundColor: 'var(--border-subtle)', margin: '0 4px' }} />
              <button
                className="btn btn-primary"
                onClick={() => handleApplyEdit(false)}
                disabled={isSavingEdit || !canEditNow}
                style={{ fontSize: '0.8rem', gap: '6px', padding: '6px 14px' }}
                title={canEditNow ? 'Save changes to source file (keeps safe .bak backup)' : 'Waiting for the full-resolution photo to finish loading…'}
              >
                <Save size={15} />
                <span>{isSavingEdit ? 'Saving...' : 'Save Changes'}</span>
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => handleApplyEdit(true)}
                disabled={isSavingEdit || !canEditNow}
                style={{ fontSize: '0.8rem', gap: '6px', padding: '6px 14px' }}
                title={canEditNow ? 'Save as a new copy in same folder' : 'Waiting for the full-resolution photo to finish loading…'}
              >
                <Copy size={15} />
                <span>Save Copy</span>
              </button>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setIsEditing(false);
                  setEditRotation(0);
                  setEditFlipH(false);
                  setCropRect(null);
                  setIsCropping(false);
                }}
                style={{ fontSize: '0.8rem', padding: '6px 10px' }}
              >
                Cancel
              </button>
            </div>
          )}

          {/* Floating Zoom & Pan Control Bar */}
          <div
            style={{
              position: 'absolute',
              bottom: '20px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 30,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '6px 12px',
              borderRadius: 'var(--radius-full)',
              backgroundColor: 'rgba(15, 23, 42, 0.88)',
              backdropFilter: 'blur(12px)',
              border: '1px solid var(--border-subtle)',
              boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
              userSelect: 'none',
            }}
          >
            <button
              className="btn btn-ghost btn-icon"
              onClick={handleZoomOut}
              disabled={zoom <= 1}
              style={{ width: '28px', height: '28px', padding: 0 }}
              title="Zoom Out (Scroll Down)"
            >
              <ZoomOut size={16} />
            </button>

            <span
              onClick={handleResetZoom}
              style={{
                fontSize: '0.78rem',
                fontWeight: 600,
                fontFamily: 'var(--font-mono)',
                color: zoom > 1 ? 'var(--accent-primary)' : 'var(--text-secondary)',
                cursor: 'pointer',
                padding: '2px 8px',
                borderRadius: '4px',
                minWidth: '48px',
                textAlign: 'center',
              }}
              title="Click to reset zoom (100%)"
            >
              {Math.round(zoom * 100)}%
            </span>

            <button
              className="btn btn-ghost btn-icon"
              onClick={handleZoomIn}
              disabled={zoom >= 6}
              style={{ width: '28px', height: '28px', padding: 0 }}
              title="Zoom In (Scroll Up)"
            >
              <ZoomIn size={16} />
            </button>

            <span style={{ width: '1px', height: '18px', backgroundColor: 'var(--border-subtle)', margin: '0 2px' }} />

            {([
              ['fit', 'Fit', 'Fit to window — shrunk to fit, never enlarged'],
              ['fill', 'Fill', 'Fill the screen — enlarge the photo to use as much of the screen as its shape allows'],
              ['original', '1:1', 'Original size — real pixels (drag to pan)'],
            ] as Array<[ViewMode, string, string]>).map(([mode, label, tip]) => {
              const active = mode === 'fit' ? zoom === 1 : viewMode === mode && Math.abs(zoom - viewModeZoomRef.current) < 0.02;
              return (
                <button
                  key={mode}
                  data-testid={`lightbox-view-${mode}`}
                  className="btn btn-ghost"
                  onClick={() => chooseViewMode(mode)}
                  title={tip}
                  style={{
                    height: '28px', padding: '0 10px', fontSize: '0.75rem', fontWeight: 600,
                    color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    backgroundColor: active ? 'rgba(59, 130, 246, 0.16)' : 'transparent',
                    borderRadius: 'var(--radius-full)',
                  }}
                >
                  {label}
                </button>
              );
            })}

            {zoom > 1 && (
              <button
                className="btn btn-ghost btn-icon"
                onClick={handleResetZoom}
                style={{ width: '28px', height: '28px', padding: 0, color: 'var(--text-muted)' }}
                title="Reset Zoom & Pan (Double click)"
              >
                <RotateCcw size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Right-Side EXIF & Info Inspector — a fixed 370px side-by-side
            pane would leave almost no room for the photo itself (or
            overflow outright) on a 375-600px phone screen, so on mobile
            this renders as a full-screen overlay on top of the photo
            instead of squishing it. */}
        {showInfo && (
          <aside style={isMobile ? {
            position: 'fixed',
            inset: 0,
            width: '100%',
            height: '100%',
            zIndex: 60,
            backgroundColor: 'var(--bg-surface)',
            padding: '16px',
            paddingTop: 'calc(16px + env(safe-area-inset-top, 0px))',
            paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
          } : {
            width: '370px',
            minWidth: '370px',
            height: '100%',
            backgroundColor: 'var(--bg-surface)',
            borderLeft: '1px solid var(--border-subtle)',
            padding: '20px 24px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '20px',
          }}>
            {/* Photo Details panel header — fav/scan/tag/show-faces actions
                live in the main lightbox header toolbar above; duplicating
                them here just doubled up the same buttons. */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h2 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
                {photo.isVideo ? 'Video Details' : 'Photo Details'}
              </h2>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setShowInfo(false)}
                title="Close Inspector (I)"
                style={{ width: '28px', height: '28px', padding: 0 }}
              >
                <X size={16} />
              </button>
            </div>

            {/* Date & File info with icon on the right side */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {isEditingDate ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <input
                      type="datetime-local"
                      value={dateInput}
                      onChange={(e) => setDateInput(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') handleSaveDate();
                        else if (e.key === 'Escape') setIsEditingDate(false);
                      }}
                      autoFocus
                      className="input"
                      style={{ fontSize: '0.85rem', padding: '6px 10px', flex: 1 }}
                    />
                    <button
                      className="btn btn-primary"
                      onClick={handleSaveDate}
                      disabled={isSavingDate}
                      style={{ width: '32px', height: '32px', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      title="Save date (Enter)"
                    >
                      {isSavingDate ? <Sparkles size={16} className="animate-spin" /> : <Check size={16} />}
                    </button>
                    <button
                      className="btn btn-ghost"
                      onClick={() => setIsEditingDate(false)}
                      disabled={isSavingDate}
                      style={{ width: '32px', height: '32px', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      title="Cancel (Esc)"
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                    {isSavingDate ? 'Updating file...' : 'Also rewrites the file\'s EXIF date + modified time when supported'}
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div style={{ fontSize: '0.875rem', fontWeight: 600 }}>{formattedDate}</div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      {photo.width && photo.height ? `${photo.width} × ${photo.height} • ` : ''}
                      {fileSizeMB} MB
                    </div>
                  </div>
                  <button
                    onClick={handleStartEditDate}
                    title="Edit date & time"
                    style={{
                      width: '32px',
                      height: '32px',
                      borderRadius: 'var(--radius-full)',
                      backgroundColor: 'rgba(255, 255, 255, 0.05)',
                      border: 'none',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      cursor: 'pointer',
                    }}
                  >
                    <Calendar size={16} color="var(--text-secondary)" />
                  </button>
                </div>
              )}

              {photo.isVirtual && photo.originalRemotePath && (
                <div style={{
                  backgroundColor: isOriginalAvailable ? 'rgba(16, 185, 129, 0.08)' : 'rgba(245, 158, 11, 0.08)',
                  borderRadius: 'var(--radius-md)',
                  padding: '12px',
                  border: isOriginalAvailable ? '1px solid rgba(16, 185, 129, 0.25)' : '1px solid rgba(245, 158, 11, 0.25)',
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '6px' }}>
                    <span style={{ fontSize: '0.8rem', fontWeight: 700, color: isOriginalAvailable ? '#34d399' : '#fbbf24' }}>
                      {isOriginalAvailable ? 'Original High-Res Connected' : 'Offline Mirror Cache (500px)'}
                    </span>
                    <div style={{
                      width: '24px',
                      height: '24px',
                      borderRadius: 'var(--radius-full)',
                      backgroundColor: isOriginalAvailable ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}>
                      <HardDrive size={13} color={isOriginalAvailable ? '#34d399' : '#fbbf24'} />
                    </div>
                  </div>

                  <div style={{
                    fontSize: '0.72rem',
                    fontFamily: 'var(--font-mono)',
                    color: 'var(--text-secondary)',
                    wordBreak: 'break-all',
                    marginBottom: '10px',
                    lineHeight: 1.4,
                  }}>
                    {photo.originalRemotePath}
                  </div>

                  {isOriginalAvailable ? (
                    <button
                      className="btn btn-secondary"
                      onClick={async () => {
                        if (!photo.originalRemotePath) return;
                        try {
                          const ok = await window.electronAPI?.openOriginalFile?.(photo.originalRemotePath);
                          if (ok === false) notify('error', 'Could not open the original file location.');
                        } catch (err) {
                          notifyError('Show original in Explorer', err);
                        }
                      }}
                      style={{ width: '100%', fontSize: '0.75rem', padding: '6px 12px', gap: '6px' }}
                    >
                      <ExternalLink size={13} />
                      <span>Show Original in Explorer</span>
                    </button>
                  ) : (
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', lineHeight: 1.3 }}>
                      Network storage is currently disconnected. Viewing local mirror cache.
                    </div>
                  )}
                </div>
              )}
            </div>

            <hr style={{ borderColor: 'var(--border-subtle)', margin: 0 }} />

            {/* Camera & Lens Details with icon on right side */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                  Camera & Settings
                </span>
                <div style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: 'var(--radius-full)',
                  backgroundColor: 'rgba(59, 130, 246, 0.1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}>
                  <Camera size={16} color="var(--accent-primary)" />
                </div>
              </div>

              {photo.exif ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.85rem' }}>
                  {photo.exif.cameraModel && (
                    <div style={{ fontWeight: 600 }}>
                      {photo.exif.cameraMake ? `${photo.exif.cameraMake} ` : ''}{photo.exif.cameraModel}
                    </div>
                  )}
                  {photo.exif.lensModel && (
                    <div style={{ color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                      {photo.exif.lensModel}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: '12px', marginTop: '6px', color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}>
                    {photo.exif.focalLength && <span>{photo.exif.focalLength}mm</span>}
                    {photo.exif.fNumber && <span>ƒ/{photo.exif.fNumber}</span>}
                    {photo.exif.exposureTime && (
                      <span>{photo.exif.exposureTime >= 0.5 ? `${Math.round(photo.exif.exposureTime * 10) / 10}s` : `1/${Math.round(1 / photo.exif.exposureTime)}s`}</span>
                    )}
                    {photo.exif.iso && <span>ISO {photo.exif.iso}</span>}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  No camera EXIF metadata recorded for this photo.
                </div>
              )}
            </div>

            {(() => {
              // A video has no vision-pipeline entry yet, but must still offer the editor for its description/keywords.
              const contentInfo = getPhotoContentEntry(photo.id)
                ?? (photo.isVideo ? { caption: '', tags: [], embedding: null, verdicts: {}, updatedAt: '' } : undefined);
              if (!contentInfo) return null;
              return (
                <>
                  <hr style={{ borderColor: 'var(--border-subtle)', margin: 0 }} />
                  <PhotoAiInfoPanel photoId={photo.id} entry={contentInfo} />
                </>
              );
            })()}

            <hr style={{ borderColor: 'var(--border-subtle)', margin: 0 }} />

            {/* Location & Map Section with icon on right side */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                  Location
                </span>
                <div style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: 'var(--radius-full)',
                  backgroundColor: 'rgba(6, 182, 212, 0.1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}>
                  <MapPin size={16} color="var(--accent-cyan)" />
                </div>
              </div>

              {isEditingLocation ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <input
                      type="text"
                      value={locationInput}
                      onChange={(e) => setLocationInput(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') handleSaveLocation();
                        else if (e.key === 'Escape') setIsEditingLocation(false);
                      }}
                      placeholder="e.g. Paris, Eiffel Tower, Home"
                      className="input"
                      autoFocus
                      style={{ fontSize: '0.85rem', padding: '6px 10px', flex: 1 }}
                    />
                    <button
                      className="btn btn-primary"
                      onClick={handleSaveLocation}
                      disabled={isSavingLocation}
                      style={{ width: '32px', height: '32px', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      title="Save location (Enter)"
                    >
                      {isSavingLocation ? <Sparkles size={16} className="animate-spin" /> : <Check size={16} />}
                    </button>
                    <button
                      className="btn btn-ghost"
                      onClick={() => setIsEditingLocation(false)}
                      disabled={isSavingLocation}
                      style={{ width: '32px', height: '32px', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                      title="Cancel (Esc)"
                    >
                      <X size={16} />
                    </button>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                      {isSavingLocation ? 'Looking up coordinates...' : 'Type a place name and press Enter — its map position updates too'}
                    </span>
                    <button
                      className="btn btn-ghost"
                      onClick={() => setShowLocationPicker(true)}
                      style={{ fontSize: '0.72rem', padding: '2px 8px', gap: '4px', height: '22px', flexShrink: 0 }}
                      title="Set the exact position on a map instead"
                    >
                      <MapPin size={11} />
                      <span>Pin on Map</span>
                    </button>
                  </div>
                </div>
              ) : photo.location ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)' }}>
                      {photo.location.label || (isFiniteCoord(photo.location.latitude) && isFiniteCoord(photo.location.longitude) ? `${photo.location.latitude.toFixed(4)}, ${photo.location.longitude.toFixed(4)}` : 'Location named')}
                    </div>
                    <div style={{ display: 'flex', gap: '4px', flexShrink: 0 }}>
                      <button
                        className="btn btn-ghost btn-icon"
                        style={{ width: '28px', height: '28px', padding: 0 }}
                        onClick={() => setShowLocationPicker(true)}
                        title="Pin exact location on map"
                      >
                        <MapPin size={13} color="var(--text-muted)" />
                      </button>
                      <button
                        className="btn btn-ghost btn-icon"
                        style={{ width: '28px', height: '28px', padding: 0 }}
                        onClick={handleStartEditLocation}
                        title="Rename Location"
                      >
                        <Edit2 size={13} color="var(--text-muted)" />
                      </button>
                    </div>
                  </div>
                  {isFiniteCoord(photo.location.latitude) && isFiniteCoord(photo.location.longitude) && (photo.location.latitude !== 0 || photo.location.longitude !== 0) && (
                    <>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                        {photo.location.latitude.toFixed(5)}°, {photo.location.longitude.toFixed(5)}°
                      </div>
                      <a
                        href={`https://www.openstreetmap.org/?mlat=${photo.location.latitude}&mlon=${photo.location.longitude}#map=15/${photo.location.latitude}/${photo.location.longitude}`}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-secondary"
                        style={{ marginTop: '4px', fontSize: '0.75rem', textDecoration: 'none' }}
                      >
                        Open in OpenStreetMap
                      </a>
                    </>
                  )}
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                    No location set.
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      className="btn btn-ghost"
                      onClick={() => setShowLocationPicker(true)}
                      style={{ fontSize: '0.75rem', padding: '4px 8px', gap: '4px', height: '26px' }}
                      title="Pin location on map"
                    >
                      <MapPin size={12} />
                      <span>Pin on Map</span>
                    </button>
                    <button
                      className="btn btn-ghost"
                      onClick={handleStartEditLocation}
                      style={{ fontSize: '0.75rem', padding: '4px 8px', gap: '4px', height: '26px' }}
                      title="Add custom location name"
                    >
                      <Edit2 size={12} />
                      <span>Add Name</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <hr style={{ borderColor: 'var(--border-subtle)', margin: 0 }} />

            {/* Albums this photo belongs to + quick-add to recent albums */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                  Albums ({photoAlbums.length})
                </span>
                <button
                  className="btn btn-ghost btn-icon"
                  onClick={() => setShowAddToAlbumModal(true)}
                  style={{ width: '26px', height: '26px', padding: 0 }}
                  title="Add to an album"
                >
                  <FolderPlus size={14} />
                </button>
              </div>

              {photoAlbums.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: quickAddAlbums.length > 0 ? '10px' : 0 }}>
                  {photoAlbums.map((a) => (
                    <span
                      key={a.id}
                      style={{
                        fontSize: '0.75rem',
                        padding: '3px 10px',
                        borderRadius: 'var(--radius-full)',
                        backgroundColor: 'var(--bg-surface-elevated)',
                        border: '1px solid var(--border-subtle)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      {a.title}
                    </span>
                  ))}
                </div>
              )}

              {quickAddAlbums.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {quickAddAlbums.map((a) => {
                    const hasChapters = (a.chapters?.length || 0) > 0;
                    const lastChapterTitle = a.chapters?.find((c) => c.id === a.lastUsedChapterId)?.title;
                    return (
                      <div key={a.id} style={{ position: 'relative', display: 'inline-flex' }}>
                        <button
                          className="btn btn-secondary"
                          onClick={() => handleQuickAddToAlbum(a.id, a.title)}
                          style={{
                            fontSize: '0.75rem', padding: '4px 10px', gap: '4px',
                            borderTopRightRadius: hasChapters ? 0 : undefined, borderBottomRightRadius: hasChapters ? 0 : undefined,
                          }}
                          title={lastChapterTitle ? `Add to "${a.title}" → "${lastChapterTitle}"` : `Add to your recently-used album "${a.title}"`}
                        >
                          <Plus size={12} />
                          <span>Add to {a.title}{lastChapterTitle ? ` → ${lastChapterTitle}` : ''}</span>
                        </button>
                        {hasChapters && (
                          <button
                            className="btn btn-secondary"
                            onClick={() => setQuickAddChapterPickerAlbumId(quickAddChapterPickerAlbumId === a.id ? null : a.id)}
                            style={{ fontSize: '0.75rem', padding: '4px 6px', borderTopLeftRadius: 0, borderBottomLeftRadius: 0, borderLeft: '1px solid var(--border-subtle)' }}
                            title="Choose a different chapter"
                          >
                            <ChevronDown size={12} />
                          </button>
                        )}
                        {quickAddChapterPickerAlbumId === a.id && (
                          <ChapterPicker
                            chapters={a.chapters || []}
                            currentChapterId={a.lastUsedChapterId}
                            onPick={(chapterId) => handleQuickAddToChapter(a.id, a.title, chapterId)}
                            onCreateNew={(title) => handleQuickAddNewChapter(a.id, a.title, title)}
                            onClose={() => setQuickAddChapterPickerAlbumId(null)}
                            anchorStyle={{ top: '32px', right: 0 }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {photoAlbums.length === 0 && quickAddAlbums.length === 0 && (
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Not in any album yet.</div>
              )}
            </div>

            <hr style={{ borderColor: 'var(--border-subtle)', margin: 0 }} />

            {/* People In Photo with icon on right side */}
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '0.85rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-muted)' }}>
                    People ({shownFaces.length})
                  </span>
                  {photo.facesLocked && (
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                        fontSize: '10px',
                        fontWeight: 600,
                        padding: '2px 6px',
                        borderRadius: 'var(--radius-full)',
                        backgroundColor: 'rgba(16, 185, 129, 0.15)',
                        color: '#10b981',
                        textTransform: 'none',
                      }}
                      title="Manually verified — locked from automatic face scanning until you click Scan again"
                    >
                      <CheckCircle2 size={11} />
                      Verified
                    </span>
                  )}
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {photo.isVideo && (
                      <button
                        className="btn btn-secondary"
                        onClick={handleAddPersonToVideo}
                        style={{ fontSize: '0.72rem', padding: '2px 8px', height: '24px', gap: '4px' }}
                        title="Tag a person who appears in this video"
                      >
                        <Plus size={12} />
                        <span>Add</span>
                      </button>
                    )}
                    {unknownFaceCount > 0 && (
                      <button
                        className="btn btn-secondary"
                        onClick={handleRemoveUnknownFaces}
                        style={{ fontSize: '0.72rem', padding: '2px 8px', height: '24px', gap: '4px' }}
                        title={`Remove ${unknownFaceCount} unknown/unnamed face${unknownFaceCount === 1 ? '' : 's'} and lock this photo from auto face-scanning until you click Scan again`}
                      >
                        <X size={12} color="#ef4444" strokeWidth={2.5} />
                        <span>Unknown</span>
                      </button>
                    )}
                    {unconfirmedFaceCount > 0 && (
                      <button
                        className="btn btn-secondary"
                        onClick={handleRemoveUnconfirmedFaces}
                        style={{ fontSize: '0.72rem', padding: '2px 8px', height: '24px', gap: '4px' }}
                        title={`Remove ${unconfirmedFaceCount} unconfirmed face${unconfirmedFaceCount === 1 ? '' : 's'} and lock this photo from auto face-scanning until you click Scan again`}
                      >
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: '14px',
                          height: '14px',
                          borderRadius: '3px',
                          border: '1.5px solid #ef4444',
                          flexShrink: 0,
                        }}>
                          <Check size={9} color="#ef4444" strokeWidth={3} />
                        </span>
                        <span>Unconfirmed</span>
                      </button>
                    )}
                    {unconfirmedFaceCount > 0 && (
                      <button
                        className="btn btn-secondary"
                        onClick={handleResetUnconfirmedFaces}
                        style={{ fontSize: '0.72rem', padding: '2px 8px', height: '24px', gap: '4px' }}
                        title={`Reset ${unconfirmedFaceCount} unconfirmed face${unconfirmedFaceCount === 1 ? '' : 's'} to unknown, keeping the face boxes`}
                      >
                        <span style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: '14px',
                          height: '14px',
                          borderRadius: '3px',
                          border: '1.5px solid #ef4444',
                          flexShrink: 0,
                        }}>
                          <ImageIcon size={9} color="#ef4444" />
                        </span>
                        <span>Unconfirmed</span>
                      </button>
                    )}
                  </div>
                </div>

                <div style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: 'var(--radius-full)',
                  backgroundColor: 'rgba(236, 72, 153, 0.1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}>
                  <Users size={16} color="#ec4899" />
                </div>
              </div>

              {shownFaces.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {[...shownFaces]
                    .sort((a, b) => getFaceSortRank(a) - getFaceSortRank(b))
                    .map((face) => {
                    const person = people.find((p) => p.id === face.personId);
                    const personName = person ? person.name : 'Unknown Person';

                    const isChipHovered = hoveredFaceId === face.id;

                    return (
                      <div
                        key={face.id}
                        onMouseEnter={() => setHoveredFaceId(face.id)}
                        onMouseLeave={() => setHoveredFaceId((prev) => (prev === face.id ? null : prev))}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '8px 10px',
                          borderRadius: 'var(--radius-md)',
                          backgroundColor: isChipHovered ? 'rgba(59, 130, 246, 0.18)' : 'var(--bg-surface-elevated)',
                          border: isChipHovered ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                          boxShadow: isChipHovered ? '0 0 12px rgba(59, 130, 246, 0.35)' : 'none',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        <div
                          onClick={() => face.personId && onNavigateToPerson && onNavigateToPerson(face.personId)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px',
                            cursor: face.personId ? 'pointer' : 'default',
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <div style={{ borderRadius: 'var(--radius-full)', overflow: 'hidden', flexShrink: 0 }}>
                            <FaceAvatar photo={photo} face={face} box={face.box} size={36} alt={personName} />
                          </div>
                          <div style={{ overflow: 'hidden' }}>
                            <div style={{
                              fontSize: '0.82rem',
                              fontWeight: 600,
                              color: 'var(--text-primary)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '6px',
                            }}>
                              <span>{personName}</span>
                              {face.dominantExpression && (
                                <span title={`Expression: ${face.dominantExpression}`} style={{ fontSize: '0.85rem' }}>
                                  {getExpressionEmoji(face.dominantExpression)}
                                </span>
                              )}
                            </div>
                            <div style={{
                              fontSize: '0.7rem',
                              color: face.isConfirmed ? 'var(--accent-emerald)' : 'var(--text-muted)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px',
                              flexWrap: 'wrap',
                            }}>
                              <span>{face.isConfirmed ? '✓ Verified' : 'Detected'}</span>
                              {face.age && <span>• ~{face.age} yrs</span>}
                              {face.gender && <span>• {face.gender === 'female' ? '♀' : '♂'} {face.gender}</span>}
                            </div>
                          </div>
                        </div>

                        {/* Curation actions on right side */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0, marginLeft: '6px' }}>
                          <button
                            className={`btn btn-icon ${face.isConfirmed ? 'btn-primary' : 'btn-ghost'}`}
                            style={{
                              width: '26px',
                              height: '26px',
                              padding: 0,
                              color: face.isConfirmed ? 'white' : 'var(--accent-emerald)',
                              backgroundColor: face.isConfirmed ? 'var(--accent-emerald)' : 'transparent',
                            }}
                            onClick={(e) => handleConfirmFace(face.id, e)}
                            title={face.isConfirmed ? 'Verified Correct' : 'Confirm person is correct'}
                          >
                            <CheckCircle2 size={14} />
                          </button>

                          {/* Reassign (Not Renuka, but Monika) */}
                          <button
                            className="btn btn-ghost btn-icon"
                            style={{ width: '26px', height: '26px', padding: 0, color: 'var(--accent-primary)' }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setReassignFace({ face, currentPersonName: personName });
                            }}
                            title={`Not ${personName}? Reassign to someone else (e.g. Monika)...`}
                          >
                            <UserCheck size={14} />
                          </button>

                          {/* Rename Person (e.g. Person 1 to Monika) */}
                          {face.personId && (
                            <button
                              className="btn btn-ghost btn-icon"
                              style={{ width: '26px', height: '26px', padding: 0, color: 'var(--text-secondary)' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                setRenamePersonState({ personId: face.personId!, currentName: personName });
                              }}
                              title={`Rename "${personName}" across all library photos`}
                            >
                              <Edit2 size={13} />
                            </button>
                          )}

                          {face.personId && (
                            <button
                              className="btn btn-ghost btn-icon"
                              style={{ width: '26px', height: '26px', padding: 0, color: 'var(--accent-amber)' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                setCoverPhotoTarget({ face, personId: face.personId!, personName });
                              }}
                              title={`Set this photo as ${personName}'s cover photo`}
                            >
                              <Star size={14} />
                            </button>
                          )}

                          {face.personId && (
                            <button
                              className="btn btn-ghost btn-icon"
                              style={{ width: '26px', height: '26px', padding: 0, color: 'var(--accent-amber)' }}
                              onClick={(e) => handleUnassignFace(face.id, personName, e)}
                              title={`Wrong Person (Remove from ${personName})`}
                            >
                              <UserX size={14} />
                            </button>
                          )}

                          <button
                            className="btn btn-ghost btn-icon"
                            style={{ width: '26px', height: '26px', padding: 0, color: 'var(--text-muted)' }}
                            onClick={(e) => { e.stopPropagation(); libraryStore.ignoreFaces([face.id]); }}
                            title="Ignore this face: hide it and never use it for recognition"
                            aria-label="Ignore this face"
                          >
                            <Ban size={14} />
                          </button>

                          <button
                            className="btn btn-ghost btn-icon"
                            style={{ width: '26px', height: '26px', padding: 0, color: 'var(--accent-rose)' }}
                            onClick={(e) => handleDeleteDetection(face.id, e)}
                            title="Delete Face Detection Box Completely"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                  {photo.isVideo ? 'No people tagged in this video yet — use Add to tag someone.' : ignoredCount > 0 ? 'No other faces in this photo.' : 'No faces detected in this photo yet.'}
                </div>
              )}
              {ignoredCount > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  <span>{ignoredCount} ignored face{ignoredCount === 1 ? '' : 's'}</span>
                  <button className="btn btn-ghost" data-testid="restore-ignored-faces" style={{ fontSize: '0.75rem', padding: '2px 8px' }} onClick={() => libraryStore.restoreIgnoredFaces(photo.id)}>
                    Restore
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Reassign Face Modal */}
      {reassignFace && (
        <ReassignFaceModal
          face={reassignFace.face}
          photo={photo}
          currentPersonName={reassignFace.currentPersonName}
          people={people}
          onClose={() => {
            const f = reassignFace.face;
            if (photo.isVideo && !libraryStore.getState().faces.find((x) => x.id === f.id)?.personId) {
              void libraryStore.deleteFaceDetection(f.id);
            }
            setReassignFace(null);
          }}
        />
      )}

      {coverPhotoTarget && (
        <SetCoverPhotoModal
          photo={photo}
          face={coverPhotoTarget.face}
          personId={coverPhotoTarget.personId}
          personName={coverPhotoTarget.personName}
          onClose={() => setCoverPhotoTarget(null)}
          onSaved={() => {
            setScanStatusMessage(`✓ Cover photo updated for ${coverPhotoTarget.personName}!`);
            setTimeout(() => setScanStatusMessage(null), 3500);
          }}
        />
      )}

      {/* Rename Person Modal */}
      {renamePersonState && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(5, 8, 15, 0.85)',
            backdropFilter: 'blur(8px)',
            zIndex: 3000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
          }}
          onClick={() => setRenamePersonState(null)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '420px',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.6)',
              overflow: 'hidden',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Edit2 size={18} color="var(--accent-primary)" />
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Rename Person
                </h3>
              </div>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setRenamePersonState(null)}
                title="Close"
              >
                <X size={16} />
              </button>
            </div>

            <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
              Rename <strong>{renamePersonState.currentName}</strong> across all recognized photos in your library.
            </p>

            <PersonNameInput
              initialValue={renamePersonState.currentName}
              onSave={(clean) => {
                const res = libraryStore.updatePersonName(renamePersonState.personId, clean);
                if (!res.success) {
                  notify('error', res.error || 'Failed to rename person');
                  return;
                }
                if (res.merged) {
                  notify('info', `Merged with existing person "${res.targetPersonName}".`);
                }
                setRenamePersonState(null);
              }}
              onCancel={() => setRenamePersonState(null)}
              isLarge={true}
              style={{ width: '100%', marginTop: '6px' }}
            />
          </div>
        </div>
      )}

      {/* Album Toast Notification */}
      {albumToast && (
        <div
          style={{
            position: 'absolute',
            top: '70px',
            right: '24px',
            zIndex: 1000,
            padding: '10px 18px',
            backgroundColor: 'rgba(16, 185, 129, 0.95)',
            color: 'white',
            fontWeight: 600,
            fontSize: '0.85rem',
            borderRadius: 'var(--radius-md)',
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
            backdropFilter: 'blur(8px)',
          }}
        >
          {albumToast}
        </div>
      )}

      {/* Modal: Pin location on map */}
      {showLocationPicker && (
        <LocationPickerModal
          initialLat={photo.location?.latitude}
          initialLng={photo.location?.longitude}
          initialLabel={photo.location?.label || photo.location?.city}
          onConfirm={handleConfirmMapLocation}
          onClose={() => setShowLocationPicker(false)}
        />
      )}

      {/* Modal: Add to Album */}
      {showAddToAlbumModal && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(5, 8, 15, 0.88)',
            backdropFilter: 'blur(10px)',
            zIndex: 3500,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
          onClick={() => setShowAddToAlbumModal(false)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '440px',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius-lg)',
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.7)',
              overflow: 'hidden',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                padding: '16px 20px',
                borderBottom: '1px solid var(--border-subtle)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <BookImage size={20} color="var(--accent-primary)" />
                <h3 style={{ fontSize: '1.15rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>
                  Add to Album
                </h3>
              </div>
              <button
                className="btn btn-ghost btn-icon"
                onClick={() => setShowAddToAlbumModal(false)}
                style={{ width: '32px', height: '32px' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddPhotoToAlbum} style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {(libraryStore.getState().albums || []).length > 0 && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '6px' }}>
                    Select Album
                  </label>
                  <select
                    className="input"
                    value={targetAlbumId}
                    onChange={(e) => {
                      setTargetAlbumId(e.target.value);
                      const album = (libraryStore.getState().albums || []).find((a) => a.id === e.target.value);
                      setTargetChapterId(album?.lastUsedChapterId || '');
                    }}
                    style={{ height: '38px', width: '100%' }}
                  >
                    <option value="new">+ Create New Album...</option>
                    {(libraryStore.getState().albums || []).map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} ({a.photoIds.length} photos)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {targetAlbumId !== 'new' && (() => {
                const album = (libraryStore.getState().albums || []).find((a) => a.id === targetAlbumId);
                if (!album?.chapters?.length) return null;
                return (
                  <div>
                    <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '6px' }}>
                      Chapter
                    </label>
                    <select
                      className="input"
                      value={targetChapterId}
                      onChange={(e) => setTargetChapterId(e.target.value)}
                      style={{ height: '38px', width: '100%' }}
                    >
                      <option value="">No chapter</option>
                      {album.chapters.map((c) => (
                        <option key={c.id} value={c.id}>{c.title}</option>
                      ))}
                    </select>
                  </div>
                );
              })()}

              {targetAlbumId === 'new' && (
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, marginBottom: '6px' }}>
                    New Album Title <span style={{ color: 'var(--accent-rose)' }}>*</span>
                  </label>
                  <input
                    type="text"
                    className="input"
                    placeholder="e.g. Family Vacation, Birthday 2024"
                    value={newAlbumTitle}
                    onChange={(e) => setNewAlbumTitle(e.target.value)}
                    autoFocus
                    required={targetAlbumId === 'new'}
                    style={{ height: '38px' }}
                  />
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setShowAddToAlbumModal(false)}
                  style={{ height: '38px', padding: '0 16px' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={targetAlbumId === 'new' && !newAlbumTitle.trim()}
                  style={{ height: '38px', padding: '0 20px' }}
                >
                  Add Photo
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
