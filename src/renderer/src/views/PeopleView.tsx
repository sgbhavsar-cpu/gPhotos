import React, { useState, useEffect, useRef, useMemo, useCallback, useDeferredValue } from 'react';
import { useEscapeLayer } from '../services/escapeStack';
import { useMarqueeSelect, MarqueeBox } from '../components/albumSelection';
import {
  Users,
  Edit2,
  Check,
  X,
  ArrowLeft,
  Merge,
  Sparkles,
  CheckCircle2,
  UserX,
  UserCheck,
  Trash2,
  Eye,
  EyeOff,
  Ban,
  Crop,
  Image as ImageIcon,
  RotateCcw,
  Camera,
  Star,
  ZoomIn,
  ZoomOut,
  Search,
  MoreVertical,
  Maximize2,
  FolderOpen
} from 'lucide-react';
import { Person, Photo, DetectedFace } from '../../../types';
import { PhotoCard } from '../components/PhotoCard';
import { FaceAvatar } from '../components/FaceAvatar';
import { PhotoSelectionActions } from '../components/PhotoSelectionActions';
import { VirtualCardGrid } from '../components/VirtualCardGrid';
import { prefetchAvatarSprites } from '../services/avatarSpriteLoader';
import { ChangeCoverFaceModal } from '../components/ChangeCoverFaceModal';
import { ReassignFaceModal } from '../components/ReassignFaceModal';
import { MergePeopleModal } from '../components/MergePeopleModal';
import { PersonNameInput } from '../components/PersonNameInput';
import { libraryStore, getLocalPhotoUrl } from '../services/libraryStore';
import { VirtualizedTimelineGallery, GalleryZoomLevel, ZOOM_LEVELS } from '../components/VirtualizedTimelineGallery';
import { useIsMobile } from '../hooks/useIsMobile';
import { notify, notifyError } from '../services/notifications';
import { DeletePersonDialog } from '../components/DeletePersonDialog';

// Fixed card height (px) — VirtualCardGrid needs it to position rows without measuring.
const PEOPLE_CARD_HEIGHT = 246;
// How many people beyond the mounted window to bake avatar sprite tiles for (2 sheets' worth).
const AVATAR_PREFETCH_AHEAD = 100;

// photoId -> Photo, built once per photos array. getCoverDetails used to do a
// linear photos.find() per card per render (5,000 cards x 24K photos).
const photoIndexCache = new WeakMap<Photo[], { byId: Map<string, Photo>; firstByPerson: Map<string, Photo> }>();
function getPhotoIndex(photos: Photo[]) {
  let index = photoIndexCache.get(photos);
  if (!index) {
    const byId = new Map<string, Photo>();
    const firstByPerson = new Map<string, Photo>();
    for (const p of photos) {
      byId.set(p.id, p);
      if (p.faces) {
        for (const f of p.faces) {
          if (f.personId && !firstByPerson.has(f.personId)) firstByPerson.set(f.personId, p);
        }
      }
    }
    index = { byId, firstByPerson };
    photoIndexCache.set(photos, index);
  }
  return index;
}
function findPhotoById(photos: Photo[], id: string): Photo | undefined {
  return getPhotoIndex(photos).byId.get(id);
}

interface PeopleViewProps {
  people: Person[];
  photos: Photo[];
  onUpdatePersonName: (personId: string, newName: string) => void;
  onMergePeople: (targetPersonId: string, sourcePersonId: string) => void;
  onSelectPhoto: (photo: Photo, contextPhotos?: Photo[], highlightPersonId?: string) => void;
  onOpenDuplicateCleaner?: (cluster?: any) => void;
  onRunSmartFlow?: (photos: Photo[]) => void;
  onToggleFavorite: (photoId: string) => void;
  onTriggerFaceDetection: () => void;
  isDetectingFaces: boolean;
  onResetAndRescan?: () => void;
  initialSelectedPersonId?: string | null;
  onClearSelectedPerson?: () => void;
  resetTrigger?: number;
}

export const PeopleView: React.FC<PeopleViewProps> = ({
  people,
  photos,
  onUpdatePersonName,
  onMergePeople,
  onSelectPhoto,
  onOpenDuplicateCleaner,
  onRunSmartFlow,
  onToggleFavorite,
  onTriggerFaceDetection,
  isDetectingFaces,
  onResetAndRescan,
  initialSelectedPersonId,
  onClearSelectedPerson,
  resetTrigger,
}) => {
  const peopleScrollRef = useRef<HTMLDivElement>(null);
  const [selectedPersonId, setSelectedPersonId] = useState<string | null>(initialSelectedPersonId || null);
  const [removedFaceIds, setRemovedFaceIds] = useState<Set<string>>(new Set());
  // Faces-curation grid: which view the card's image shows (default is the cropped face thumbnail,
  // same as before this existed), and which card is currently hovered (drives the corner overlay).
  const [faceViewModes, setFaceViewModes] = useState<Record<string, 'zoomedThumb' | 'fullThumb' | 'zoomedOriginal' | 'fullOriginal'>>({});
  const [hoveredFaceCardId, setHoveredFaceCardId] = useState<string | null>(null);
  /** What every Zoomed Faces card shows unless it was changed on its own (kept for this session only: originals are slow). */
  const [allFacesViewMode, setAllFacesViewMode] = useState<'zoomedThumb' | 'fullThumb' | 'zoomedOriginal' | 'fullOriginal'>('zoomedThumb');

  useEffect(() => {
    if (initialSelectedPersonId) {
      setSelectedPersonId(initialSelectedPersonId);
    }
    setRemovedFaceIds(new Set());
  }, [initialSelectedPersonId]);

  useEffect(() => {
    if (resetTrigger) {
      setSelectedPersonId(null);
      if (onClearSelectedPerson) onClearSelectedPerson();
    }
  }, [resetTrigger]);
  const [editingPersonId, setEditingPersonId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [learningNotification, setLearningNotification] = useState<string | null>(null);
  const [tipDismissed, setTipDismissed] = useState(false);
  const [mergeSelection, setMergeSelection] = useState<string[]>([]);
  // Multi-select in a person's Photos grid (click checkmark / Ctrl-click / drag), like the main Gallery.
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<Set<string>>(new Set());
  const selectedPhotoIdsRef = useRef(selectedPhotoIds);
  selectedPhotoIdsRef.current = selectedPhotoIds;
  useEffect(() => { setSelectedPhotoIds(new Set()); }, [selectedPersonId]);
  // Zoomed Faces: tick boxes on the cards. Shift+click ticks every card between this one and the last one ticked.
  const lastTickedIndexRef = useRef<number | null>(null);
  const tickFaceCard = (index: number, photoId: string, ids: string[], shift: boolean) => {
    const last = lastTickedIndexRef.current; // read now: the updater below runs later, after the ref has moved on
    setSelectedPhotoIds((prev) => {
      const next = new Set(prev);
      if (shift && last !== null && last !== index) {
        const [a, b] = last < index ? [last, index] : [index, last];
        for (let i = a; i <= b; i++) next.add(ids[i]);
      } else if (!next.delete(photoId)) {
        next.add(photoId);
      }
      return next;
    });
    lastTickedIndexRef.current = index;
  };
  const toggleSelectPhoto = useCallback((id: string) => {
    setSelectedPhotoIds((prev) => { const n = new Set(prev); if (!n.delete(id)) n.add(id); return n; });
  }, []);
  const [isMergeMode, setIsMergeMode] = useState(false);
  const [viewMode, setViewMode] = useState<'photos' | 'faces'>('photos');
  // Zoomed Faces selects like the album / main photo list: tick boxes, any click once something is ticked, and a rubber band.
  // Zoomed Faces can hide the faces already confirmed, to leave only the ones that still need a decision (remembered).
  const [showConfirmedFaces, setShowConfirmedFaces] = useState<boolean>(() => { try { return localStorage.getItem('gphotos_faces_show_confirmed') !== '0'; } catch { return true; } });
  const facesScrollRef = useRef<HTMLDivElement>(null);
  const facesMarquee = useMarqueeSelect({ containerRef: facesScrollRef, selected: selectedPhotoIds, onChange: setSelectedPhotoIds, enabled: viewMode === 'faces' });
  const [zoomLevel, setZoomLevel] = useState<GalleryZoomLevel>('medium');
  const [peopleSearchQuery, setPeopleSearchQuery] = useState('');
  const [showAllPeople, setShowAllPeople] = useState(false);
  const [showHiddenPeople, setShowHiddenPeople] = useState(false);
  const isMobile = useIsMobile();
  // Collapsible "more options" panels so the persistent toolbar never grows
  // past one compact row on mobile — mirrors the pattern established in
  // GalleryView (see its `showMobileTools` state and titleBlock/filterChips
  // extraction for the rationale).
  const [showDetailTools, setShowDetailTools] = useState(false);
  const [showGridTools, setShowGridTools] = useState(false);

  // Modal states
  const [reassignTarget, setReassignTarget] = useState<{
    face: DetectedFace;
    photo: Photo;
    currentPersonName?: string;
    faceIds?: string[];
  } | null>(null);

  const [mergeModalPair, setMergeModalPair] = useState<{
    personA: Person;
    personB?: Person;
  } | null>(null);

  const [personForCoverModal, setPersonForCoverModal] = useState<Person | null>(null);

  // Escape backs out one level at a time: dialogs, merge mode, the photo selection, then the open person.
  useEscapeLayer(!!(reassignTarget || personForCoverModal || mergeModalPair || editingPersonId || isMergeMode || selectedPhotoIds.size > 0 || selectedPersonId), () => {
    if (reassignTarget) setReassignTarget(null);
    else if (personForCoverModal) setPersonForCoverModal(null);
    else if (mergeModalPair) setMergeModalPair(null);
    else if (editingPersonId) setEditingPersonId(null);
    else if (isMergeMode) { setIsMergeMode(false); setMergeSelection([]); }
    else if (selectedPhotoIds.size > 0) setSelectedPhotoIds(new Set()); // first Escape only deselects
    else { setSelectedPersonId(null); if (onClearSelectedPerson) onClearSelectedPerson(); }
  });

  // If a person is selected, show their virtual album
  const selectedPerson = people.find((p) => p.id === selectedPersonId);

  // Find all photos and corresponding face objects for this person (filtering out immediately removed faces).
  // Memoized: it scans every photo, and this component re-renders on each banner/rename keystroke.
  const personPhotoItems = useMemo(() => {
    if (!selectedPerson) return [] as Array<{ photo: Photo; face: DetectedFace }>;
    const out: Array<{ photo: Photo; face: DetectedFace }> = [];
    for (const photo of photos) {
      const face = photo.faces?.find((f) => f.personId === selectedPerson.id);
      if (face && !removedFaceIds.has(face.id)) out.push({ photo, face });
    }
    return out;
  }, [photos, selectedPerson?.id, removedFaceIds]);
  // Stable array identity so VirtualizedTimelineGallery's grouping memo isn't invalidated every render.
  const personPhotos = useMemo(() => personPhotoItems.map((item) => item.photo), [personPhotoItems]);
  /** What the Zoomed Faces grid shows: everything, or only the faces not yet confirmed. */
  const visibleFaceItems = useMemo(() => (showConfirmedFaces ? personPhotoItems : personPhotoItems.filter(({ face }) => !face.isConfirmed)), [personPhotoItems, showConfirmedFaces]);
  const changeShowConfirmed = (show: boolean) => {
    setShowConfirmedFaces(show);
    try { localStorage.setItem('gphotos_faces_show_confirmed', show ? '1' : '0'); } catch {}
    // Hiding the confirmed faces also drops them from the selection, so a bulk action never touches what you cannot see.
    if (!show) {
      const hidden = new Set(personPhotoItems.filter(({ face }) => face.isConfirmed).map(({ photo }) => photo.id));
      setSelectedPhotoIds((prev) => (hidden.size === 0 ? prev : new Set([...prev].filter((id) => !hidden.has(id)))));
    }
  };

  // Most-photographed first — a name-sorted list buries the people you
  // actually care about among one-off/misdetected entries.
  const deferredSearchQuery = useDeferredValue(peopleSearchQuery);
  const filteredPeople = useMemo(() => {
    const sorted = [...people].sort((a, b) => b.photoCount - a.photoCount);
    // Hidden people appear only on request, and then whatever their photo count, so they can be brought back.
    const byCount = sorted.filter((p) => (p.isHidden ? showHiddenPeople : showAllPeople || p.photoCount > 2));
    const q = deferredSearchQuery.trim().toLowerCase();
    return q ? byCount.filter((p) => p.name.toLowerCase().includes(q)) : byCount;
  }, [people, showAllPeople, showHiddenPeople, deferredSearchQuery]);
  const hiddenCount = useMemo(() => people.filter((p) => p.isHidden).length, [people]);

  const handleStartRename = (person: Person, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    setEditingPersonId(person.id);
  };

  const handleSaveRename = (personId: string, newName: string) => {
    const clean = newName.trim();
    if (clean) {
      // Call the store exactly once (the onUpdatePersonName prop wraps the same store call): a second
      // call after a merge finds the source person gone and used to report a bogus "Person not found".
      let res: ReturnType<typeof libraryStore.updatePersonName> | undefined;
      try {
        res = libraryStore.updatePersonName(personId, clean);
      } catch (err) {
        notifyError('Rename person', err);
        return;
      }
      if (res && !res.success) {
        notify('error', res.error || 'Could not rename this person.');
        return;
      }
      if (res && res.merged) {
        notify('info', `Merged into existing person "${res.targetPersonName || clean}".`);
        if (selectedPersonId === personId) {
          const target = people.find((p) => p.id !== personId && p.name.toLowerCase() === clean.toLowerCase());
          if (target) setSelectedPersonId(target.id);
          else setSelectedPersonId(null);
        }
      }
    }
    setEditingPersonId(null);
  };

  const handleCancelRename = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setEditingPersonId(null);
  };

  const toggleMergeSelect = (personId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setMergeSelection((prev) =>
      prev.includes(personId) ? prev.filter((id) => id !== personId) : [...prev, personId]
    );
  };

  const handleExecuteMerge = () => {
    if (mergeSelection.length === 2) {
      const p1 = people.find((p) => p.id === mergeSelection[0]);
      const p2 = people.find((p) => p.id === mergeSelection[1]);
      if (p1 && p2) {
        setMergeModalPair({ personA: p1, personB: p2 });
      }
    }
  };

  // Find cover photo and corresponding cover face
  const getCoverDetails = (person: Person): { photo?: Photo; face?: DetectedFace } => {
    let photo: Photo | undefined;
    let face: DetectedFace | undefined;

    if (person.coverPhotoId) {
      photo = findPhotoById(photos, person.coverPhotoId);
    }
    if (!photo) {
      photo = getPhotoIndex(photos).firstByPerson.get(person.id);
    }

    if (photo && photo.faces) {
      if (person.coverFaceId) {
        face = photo.faces.find((f) => f.id === person.coverFaceId);
      }
      if (!face) {
        face = photo.faces.find((f) => f.personId === person.id);
      }
    }

    return { photo, face };
  };

  // Face curation actions with Active Learning propagation
  const handleConfirmFace = async (faceId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const result = await libraryStore.confirmFace(faceId);
    if (result && result.newlyAssignedCount > 0) {
      setLearningNotification(
        `✓ Face confirmed! Discovered ${result.newlyAssignedCount} additional photo${result.newlyAssignedCount > 1 ? 's' : ''} of ${selectedPerson?.name || 'this person'} using learned 2.5x weighted centroid.`
      );
    } else {
      setLearningNotification(
        `✓ Face confirmed! Centroid updated with 2.5x ground-truth weight to improve future recognition.`
      );
    }
    setTimeout(() => {
      setLearningNotification((curr) => curr?.startsWith('✓') ? null : curr);
    }, 4500);
  };

  const handleUnassignFace = async (faceId: string, personName: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setRemovedFaceIds((prev) => new Set([...prev, faceId]));
    const res = await libraryStore.unassignFaceFromPerson(faceId);
    const photoName = res?.photoName || 'Photo';
    setLearningNotification(`✕ ${photoName} removed from ${personName}'s album.`);
    setTimeout(() => {
      setLearningNotification((curr) => curr?.startsWith('✕') ? null : curr);
    }, 3500);
  };

  // "Mark all as correct/not correct" — the same per-face actions above, applied to every
  // currently-shown (not yet removed) match at once, for a person with many matches to curate.
  const handleMarkAllCorrect = async () => {
    if (!selectedPerson) return;
    const toConfirm = personPhotoItems.filter(({ face }) => !face.isConfirmed);
    if (toConfirm.length === 0) return;
    if (!window.confirm(`Mark all ${toConfirm.length} unconfirmed photo${toConfirm.length === 1 ? '' : 's'} as ${selectedPerson.name}?`)) return;
    // Sequential, not Promise.all: each confirmFace mutates shared state (people/faces), and its own
    // internal yields already keep the UI responsive across however many faces this is.
    await libraryStore.confirmFaces(toConfirm.map(({ face }) => face.id));
    setLearningNotification(`✓ Confirmed ${toConfirm.length} photo${toConfirm.length === 1 ? '' : 's'} of ${selectedPerson.name}.`);
    setTimeout(() => setLearningNotification((curr) => curr?.startsWith('✓') ? null : curr), 4500);
  };

  const handleMarkAllIncorrect = async () => {
    if (!selectedPerson || personPhotoItems.length === 0) return;
    if (!window.confirm(`Remove all ${personPhotoItems.length} photo${personPhotoItems.length === 1 ? '' : 's'} from ${selectedPerson.name}'s album? This can't be undone in one step.`)) return;
    const ids = personPhotoItems.map(({ face }) => face.id);
    setRemovedFaceIds((prev) => new Set([...prev, ...ids]));
    for (const id of ids) await libraryStore.unassignFaceFromPerson(id);
    setLearningNotification(`✕ Removed ${ids.length} photo${ids.length === 1 ? '' : 's'} from ${selectedPerson.name}'s album.`);
    setTimeout(() => setLearningNotification((curr) => curr?.startsWith('✕') ? null : curr), 3500);
  };

  // Same per-face actions as "mark all", limited to the photos picked in the Photos grid.
  const handleSelectedFaces = async (action: 'confirm' | 'remove' | 'ignore') => {
    if (!selectedPerson) return;
    const items = (viewMode === 'faces' ? visibleFaceItems : personPhotoItems).filter(({ photo }) => selectedPhotoIds.has(photo.id));
    if (items.length === 0) return;
    const n = items.length;
    const label = `${n} photo${n === 1 ? '' : 's'}`;
    if (action === 'ignore') {
      if (!window.confirm(`Ignore the face in ${label}? Ignored faces are hidden and never used for recognition again. You can restore them from each photo.`)) return;
      const ids = items.map(({ face }) => face.id);
      setRemovedFaceIds((prev) => new Set([...prev, ...ids]));
      setSelectedPhotoIds(new Set());
      libraryStore.ignoreFaces(ids);
      setLearningNotification(`✕ Ignored the face in ${label}.`);
    } else if (action === 'remove') {
      if (!window.confirm(`Remove ${label} from ${selectedPerson.name}'s album?`)) return;
      const ids = items.map(({ face }) => face.id);
      setRemovedFaceIds((prev) => new Set([...prev, ...ids]));
      setSelectedPhotoIds(new Set());
      for (const id of ids) await libraryStore.unassignFaceFromPerson(id);
      setLearningNotification(`✕ Removed ${label} from ${selectedPerson.name}'s album.`);
    } else {
      setSelectedPhotoIds(new Set());
      await libraryStore.confirmFaces(items.filter(({ face }) => !face.isConfirmed).map(({ face }) => face.id));
      setLearningNotification(`✓ Confirmed ${label} of ${selectedPerson.name}.`);
    }
    setTimeout(() => setLearningNotification((curr) => (curr?.startsWith('✓') || curr?.startsWith('✕') ? null : curr)), 4000);
  };

  const handleReassignSelected = () => {
    if (!selectedPerson) return;
    const items = (viewMode === 'faces' ? visibleFaceItems : personPhotoItems).filter(({ photo }) => selectedPhotoIds.has(photo.id));
    if (items.length === 0) return;
    setReassignTarget({ ...items[0], currentPersonName: selectedPerson.name, faceIds: items.map(({ face }) => face.id) });
  };

  const handleIgnoreFace = (faceId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setRemovedFaceIds((prev) => new Set([...prev, faceId]));
    libraryStore.ignoreFaces([faceId]);
    setLearningNotification('✕ Face ignored. You can restore it from the photo.');
    setTimeout(() => setLearningNotification((curr) => (curr?.startsWith('✕') ? null : curr)), 3500);
  };

  const handleDeleteDetection = (faceId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    libraryStore.deleteFaceDetection(faceId);
  };

  const [personToDelete, setPersonToDelete] = useState<{ id: string; name: string; faceCount: number } | null>(null);
  const handleDeletePerson = (personId: string, personName: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setPersonToDelete({ id: personId, name: personName, faceCount: libraryStore.getFaceIdsOfPerson(personId).length });
  };

  const confirmDeletePerson = async (rematch: boolean) => {
    const target = personToDelete;
    setPersonToDelete(null);
    if (!target) return;
    try {
      if (selectedPersonId === target.id) {
        setSelectedPersonId(null);
      }
      const faceIds = libraryStore.getFaceIdsOfPerson(target.id);
      await libraryStore.deletePerson(target.id);
      Promise.resolve(window.electronAPI?.deletePersonAvatar?.(target.id)).catch(() => {});
      // Choice made in the dialog: match the freed faces to the remaining confirmed people, in the background a moment later.
      if (rematch && faceIds.length > 0 && window.electronAPI?.runFaceSecondPass) {
        setTimeout(async () => {
          try {
            await libraryStore.flushSaveImmediately(); // the faces must be unassigned in the database before they can be matched
            const res = await window.electronAPI!.runFaceSecondPass!({ scope: 'all', faceIds });
            if (res.success) {
              const n = libraryStore.applyFaceAssignments(res.assignments ?? []);
              notify('info', n > 0 ? `${n.toLocaleString()} of ${target.name}'s faces were matched to other people; ${(faceIds.length - n).toLocaleString()} stay unknown.` : `${target.name}'s faces matched nobody, so they stay unknown.`);
            }
          } catch (err) {
            notifyError('Match the freed faces again', err);
          }
        }, 1500);
      }
    } catch (err) {
      notifyError(`Delete ${target.name}`, err);
    }
  };

  // ================= 1. Person Virtual Album Detail View =================
  if (selectedPerson) {
    const { photo: coverPhoto, face: coverFace } = getCoverDetails(selectedPerson);

    // Shared JSX built once, arranged differently for desktop vs mobile below
    // — same reasoning as GalleryView's titleBlock/filterChips extraction:
    // this header used to let Change Cover/AI Best Face/Find More Photos/View
    // Switcher/Zoom controls overflow off the right edge (no flexWrap) on a
    // narrow screen instead of wrapping or collapsing.
    const backButton = (
      <button
        className="btn btn-ghost btn-icon"
        onClick={() => {
          setSelectedPersonId(null);
          if (onClearSelectedPerson) onClearSelectedPerson();
        }}
        title="Back to People"
      >
        <ArrowLeft size={20} />
      </button>
    );

    const coverAvatarBlock = (
      <div
        style={{
          position: 'relative',
          border: '3px solid var(--accent-primary)',
          borderRadius: 'var(--radius-full)',
          boxShadow: '0 4px 14px rgba(59, 130, 246, 0.35)',
          overflow: 'hidden',
          cursor: 'pointer',
          flexShrink: isMobile ? 0 : undefined,
        }}
        onClick={() => setPersonForCoverModal(selectedPerson)}
        title="Click to choose a different face or photo as cover"
      >
        <FaceAvatar
          photo={coverPhoto}
          face={coverFace}
          box={coverFace?.box}
          size={isMobile ? 44 : 68}
          alt={selectedPerson.name}
          personId={selectedPerson.id}
          preferOriginal
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.4)',
            opacity: 0,
            transition: 'opacity 0.2s ease',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
          onMouseEnter={(e) => (e.currentTarget.style.opacity = '1')}
          onMouseLeave={(e) => (e.currentTarget.style.opacity = '0')}
        >
          <Camera size={isMobile ? 16 : 20} color="white" />
        </div>
      </div>
    );

    const nameBlock = (
      <div style={isMobile ? { minWidth: 0, overflow: 'hidden' } : undefined}>
        {editingPersonId === selectedPerson.id ? (
          <PersonNameInput
            initialValue={selectedPerson.name}
            onSave={(val) => handleSaveRename(selectedPerson.id, val)}
            onCancel={() => setEditingPersonId(null)}
            isLarge={true}
          />
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: isMobile ? 0 : undefined }}>
            <h2
              style={isMobile ? {
                fontSize: '1.05rem',
                fontWeight: 700,
                color: 'var(--text-primary)',
                cursor: 'pointer',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                minWidth: 0,
              } : {
                fontSize: '1.45rem',
                fontWeight: 700,
                color: 'var(--text-primary)',
                cursor: 'pointer',
              }}
              onClick={() => handleStartRename(selectedPerson)}
              title="Click to rename"
            >
              {selectedPerson.name}
            </h2>
            <button
              className="btn btn-ghost btn-icon"
              style={{ width: '36px', height: '36px', flexShrink: isMobile ? 0 : undefined }}
              onClick={(e) => handleStartRename(selectedPerson, e)}
              title="Rename Person"
            >
              <Edit2 size={18} color="var(--text-muted)" />
            </button>
            <button
              className="btn btn-ghost btn-icon"
              style={{ width: '36px', height: '36px', color: 'var(--accent-rose)', flexShrink: isMobile ? 0 : undefined }}
              onClick={(e) => handleDeletePerson(selectedPerson.id, selectedPerson.name, e)}
              title={`Delete ${selectedPerson.name}`}
            >
              <Trash2 size={18} />
            </button>
          </div>
        )}

        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginTop: '2px' }}>
          {personPhotoItems.length} {personPhotoItems.length === 1 ? 'photo' : 'photos'} recognized
        </div>
      </div>
    );

    const changeCoverButton = (
      <button
        className="btn btn-ghost btn-icon"
        onClick={() => setPersonForCoverModal(selectedPerson)}
        title="Change cover face — pick which face or photo represents this person in People"
      >
        <Camera size={18} />
      </button>
    );

    const aiBestFaceButton = (
      <button
        className="btn btn-ghost btn-icon"
        onClick={() => {
          let updated: ReturnType<typeof libraryStore.autoSelectBestFaceCover> | null = null;
          try {
            updated = libraryStore.autoSelectBestFaceCover(selectedPerson.id);
          } catch (err) {
            notifyError('AI best face', err);
            return;
          }
          if (updated) {
            setLearningNotification(
              `✓ AI auto-selected the clearest, smiling, high-resolution face for ${selectedPerson.name}!`
            );
            setTimeout(() => setLearningNotification(null), 4500);
          }
        }}
        title="AI Best Face — automatically pick the sharpest, largest, clearest smiling face as cover"
      >
        <Star size={18} color="#f59e0b" fill="#f59e0b" />
      </button>
    );

    const findMorePhotosButton = (
      <button
        className="btn btn-ghost btn-icon"
        onClick={async () => {
          let res: { newlyAssignedCount: number; affectedPhotosCount: number };
          try {
            if (window.electronAPI?.runFaceSecondPass) {
              // Second pass: only faces nobody has claimed, matched against the faces you confirmed for this person.
              setLearningNotification(`Looking for more of ${selectedPerson.name}…`);
              await libraryStore.flushSaveImmediately();
              const r = await window.electronAPI.runFaceSecondPass({ scope: 'all', personId: selectedPerson.id });
              if (!r.success) throw new Error(r.error || 'The search failed.');
              const n = libraryStore.applyFaceAssignments(r.assignments ?? []);
              res = { newlyAssignedCount: n, affectedPhotosCount: n };
              setLearningNotification(
                n > 0
                  ? `✓ Found ${n.toLocaleString()} more face${n === 1 ? '' : 's'} of ${selectedPerson.name}. ${(r.stillUnknown ?? 0).toLocaleString()} unknown face${(r.stillUnknown ?? 0) === 1 ? '' : 's'} left.`
                  : `No more matches for ${selectedPerson.name}: ${(r.candidates ?? 0).toLocaleString()} unknown face${(r.candidates ?? 0) === 1 ? '' : 's'} checked, none close enough. Confirm a few more faces of ${selectedPerson.name} to help.`
              );
              setTimeout(() => setLearningNotification(null), 6000);
              return;
            }
            res = await libraryStore.propagateLearnedFaces(selectedPerson.id);
          } catch (err) {
            setLearningNotification(null);
            notifyError('Find more photos', err);
            return;
          }
          if (res.newlyAssignedCount > 0) {
            setLearningNotification(
              `✓ Added ${res.newlyAssignedCount} newly discovered photo${res.newlyAssignedCount > 1 ? 's' : ''} to ${selectedPerson.name}'s album using quality-weighted centroid!`
            );
          } else {
            setLearningNotification(
              `Scanned library with ${selectedPerson.name}'s 2.5x weighted centroid profile. All eligible faces are up to date.`
            );
          }
          setTimeout(() => setLearningNotification(null), 5000);
        }}
        title="Find more of this person — checks faces nobody has claimed against the faces you confirmed"
      >
        <Sparkles size={18} color="#c084fc" />
      </button>
    );

    const mergePersonButton = people.length >= 2 ? (
      <button
        className="btn btn-ghost btn-icon"
        onClick={() => setMergeModalPair({ personA: selectedPerson })}
        title={`Merge ${selectedPerson.name} with another person`}
      >
        <Merge size={18} />
      </button>
    ) : null;

    const viewModeSwitcher = (
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', borderLeft: isMobile ? 'none' : '1px solid var(--border-subtle)', paddingLeft: isMobile ? 0 : '8px' }}>
        <button
          className={`btn ${viewMode === 'photos' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setViewMode('photos')}
          style={{ fontSize: '0.75rem', padding: '6px 12px' }}
        >
          <ImageIcon size={14} />
          <span>Full Photos</span>
        </button>
        <button
          className={`btn ${viewMode === 'faces' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setViewMode('faces')}
          style={{ fontSize: '0.75rem', padding: '6px 12px' }}
        >
          <Crop size={14} />
          <span>Zoomed Faces</span>
        </button>
      </div>
    );

    const markAllButtonsBlock = viewMode === 'faces' && personPhotoItems.length > 0 ? (
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', borderLeft: isMobile ? 'none' : '1px solid var(--border-subtle)', paddingLeft: isMobile ? 0 : '8px' }}>
        <button
          className="btn btn-ghost btn-icon"
          onClick={handleMarkAllCorrect}
          title={`Mark all ${personPhotoItems.length} as correct (confirm all as ${selectedPerson.name})`}
          style={{ color: '#10b981' }}
        >
          <UserCheck size={18} />
        </button>
        <button
          className="btn btn-ghost btn-icon"
          onClick={handleMarkAllIncorrect}
          title={`Mark all ${personPhotoItems.length} as not correct (remove all from ${selectedPerson.name}'s album)`}
          style={{ color: '#ef4444' }}
        >
          <UserX size={18} />
        </button>
      </div>
    ) : null;

    const zoomControlsBlock = (
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', borderLeft: isMobile ? 'none' : '1px solid var(--border-subtle)', paddingLeft: isMobile ? 0 : '8px' }}>
        <button
          className="btn btn-ghost btn-icon"
          disabled={zoomLevel === 'years'}
          onClick={() => {
            const idx = ZOOM_LEVELS.indexOf(zoomLevel);
            if (idx > 0) setZoomLevel(ZOOM_LEVELS[idx - 1]);
          }}
          style={{ width: '28px', height: '28px' }}
          title="Zoom Out (Ctrl + Wheel Down)"
        >
          <ZoomOut size={14} />
        </button>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            backgroundColor: 'var(--bg-surface-elevated)',
            padding: '2px',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--border-subtle)',
          }}
          title="Ctrl + Mouse Wheel to zoom"
        >
          {([
            { id: 'years', label: 'Years' },
            { id: 'months', label: 'Months' },
            { id: 'very_small', label: 'XS' },
            { id: 'small', label: 'S' },
            { id: 'medium', label: 'M' },
            { id: 'large', label: 'L' },
          ] as const).map(({ id, label }) => (
            <button
              key={id}
              className={`btn ${zoomLevel === id ? 'btn-primary' : 'btn-ghost'}`}
              onClick={() => setZoomLevel(id)}
              style={{ padding: '2px 8px', fontSize: '0.72rem', height: '24px' }}
            >
              {label}
            </button>
          ))}
        </div>

        <button
          className="btn btn-ghost btn-icon"
          disabled={zoomLevel === 'large'}
          onClick={() => {
            const idx = ZOOM_LEVELS.indexOf(zoomLevel);
            if (idx < ZOOM_LEVELS.length - 1) setZoomLevel(ZOOM_LEVELS[idx + 1]);
          }}
          style={{ width: '28px', height: '28px' }}
          title="Zoom In (Ctrl + Wheel Up)"
        >
          <ZoomIn size={14} />
        </button>
      </div>
    );

    return (
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {/* Person Header */}
        {isMobile ? (
          <div style={{ borderBottom: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}>
            {/* Row 1: back + avatar + name/rename/delete + a single toggle
                for the rest, so the persistent bar stays one compact row. */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', padding: '10px 12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
                {backButton}
                {coverAvatarBlock}
                {nameBlock}
              </div>
              <button
                className={`btn ${showDetailTools ? 'btn-primary' : 'btn-ghost'} btn-icon`}
                onClick={() => setShowDetailTools((v) => !v)}
                style={{ width: '34px', height: '34px', flexShrink: 0 }}
                title="More options"
                aria-expanded={showDetailTools}
              >
                <MoreVertical size={18} />
              </button>
            </div>

            {/* Collapsed by default: Change Cover/AI Best Face/Find More
                Photos + View Switcher + Zoom controls, only taking up space
                when the user actually asks for them. */}
            {showDetailTools && (
              <div style={{
                padding: '10px 12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                borderTop: '1px solid var(--border-subtle)',
                backgroundColor: 'var(--bg-surface-elevated)',
              }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {changeCoverButton}
                  {aiBestFaceButton}
                  {findMorePhotosButton}
                  {mergePersonButton}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  {viewModeSwitcher}
                  {markAllButtonsBlock}
                </div>
                {viewMode === 'photos' && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 600 }}>Grid size</span>
                    {zoomControlsBlock}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          <div style={{
            padding: '20px 32px',
            borderBottom: '1px solid var(--border-subtle)',
            backgroundColor: 'var(--bg-surface)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
              {backButton}
              {coverAvatarBlock}
              {nameBlock}
            </div>

            {/* Action Bar: Cover Face, Find More Photos via Learned Centroid & View Switcher */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              {changeCoverButton}
              {aiBestFaceButton}
              {findMorePhotosButton}
              {mergePersonButton}
              {viewModeSwitcher}
              {markAllButtonsBlock}
              {viewMode === 'photos' && zoomControlsBlock}
            </div>
          </div>
        )}

        {/* Active Learning Guidance & Feedback Banner */}
        {learningNotification ? (
          <div style={{
            padding: '10px 32px',
            backgroundColor: 'rgba(16, 185, 129, 0.15)',
            borderBottom: '1px solid rgba(16, 185, 129, 0.3)',
            fontSize: '0.82rem',
            fontWeight: 600,
            color: 'var(--accent-emerald)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}>
            <Sparkles size={16} color="var(--accent-emerald)" />
            <span>{learningNotification}</span>
          </div>
        ) : !tipDismissed && (
          <div style={{
            padding: '8px 32px',
            backgroundColor: 'rgba(59, 130, 246, 0.08)',
            borderBottom: '1px solid var(--border-subtle)',
            fontSize: '0.78rem',
            color: 'var(--text-secondary)',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
          }}>
            <Sparkles size={14} color="var(--accent-primary)" />
            <span style={{ flex: 1 }}>Tip: Confirming photos gives those faces a 2.5x weight multiplier in AI recognition, automatically pulling more matching photos into this album!</span>
            <button
              className="btn btn-ghost btn-icon"
              onClick={() => setTipDismissed(true)}
              title="Dismiss tip"
              style={{ width: '22px', height: '22px', padding: 0, flexShrink: 0 }}
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Photos View: Virtualized Timeline Gallery with 6 Zoom Levels (Years, Months, XS, S, M, L) */}
        {viewMode === 'photos' && selectedPhotoIds.size > 0 && (
          <div style={{ padding: '6px 32px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', borderBottom: '1px solid var(--border-subtle)', fontSize: '0.85rem' }}>
            <strong style={{ flex: 1 }}>{selectedPhotoIds.size} selected</strong>
            <button className="btn btn-ghost" onClick={() => handleSelectedFaces('confirm')} style={{ color: '#10b981' }}><UserCheck size={16} /> Correct</button>
            <button className="btn btn-ghost" onClick={() => handleSelectedFaces('remove')} style={{ color: '#ef4444' }}><UserX size={16} /> Not this person</button>
            <button className="btn btn-ghost" data-testid="photo-ignore-selected" onClick={() => handleSelectedFaces('ignore')} title="Hide these faces and never use them for recognition"><Ban size={16} /> Ignore</button>
            <button className="btn btn-ghost" data-testid="photo-reassign-selected" onClick={handleReassignSelected}><Users size={16} /> Reassign</button>
            <PhotoSelectionActions
              selected={personPhotos.filter((p) => selectedPhotoIds.has(p.id))}
              allPhotos={photos}
              onDone={() => setSelectedPhotoIds(new Set())}
              onOpenDuplicateCleaner={onOpenDuplicateCleaner}
              onRunSmartFlow={onRunSmartFlow}
            />
            <button className="btn btn-ghost" onClick={() => setSelectedPhotoIds(new Set())}>Clear</button>
          </div>
        )}
        {viewMode === 'photos' ? (
          <VirtualizedTimelineGallery
            photos={personPhotos}
            isSelectMode={selectedPhotoIds.size > 0}
            selectedIds={selectedPhotoIds}
            onToggleSelect={toggleSelectPhoto}
            onSelectionChange={setSelectedPhotoIds}
            zoomLevel={zoomLevel}
            onZoomChange={setZoomLevel}
            onSelectPhoto={(p) => onSelectPhoto(p, personPhotos, selectedPerson.id)}
            onToggleFavorite={onToggleFavorite}
            emptyMessage={`No photos found for ${selectedPerson.name}.`}
          />
        ) : (
          /* Faces Curation View: Zoomed Face Headshots with YES/NO buttons */
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <div
              data-testid="face-select-bar"
              style={{ flexShrink: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', padding: '10px 24px', borderBottom: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-surface)', fontSize: '0.85rem' }}
            >
              <label data-testid="face-show-confirmed-label" style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', fontSize: '0.8rem' }} title="Untick to see only the faces you have not confirmed yet">
                <input type="checkbox" data-testid="face-show-confirmed" checked={showConfirmedFaces} onChange={(e) => changeShowConfirmed(e.target.checked)} />
                Show confirmed photos
              </label>
              <button className="btn btn-secondary" data-testid="face-select-all" onClick={() => { setSelectedPhotoIds(new Set(visibleFaceItems.map(({ photo }) => photo.id))); }} style={{ fontSize: '0.78rem', padding: '4px 10px' }}>
                Select all {visibleFaceItems.length.toLocaleString()}
              </button>
              {selectedPhotoIds.size > 0 ? (
                <>
                  <strong data-testid="face-selected-count" style={{ flex: 1, minWidth: '90px' }}>{selectedPhotoIds.size} selected</strong>
                  <button className="btn btn-ghost" data-testid="face-confirm-selected" onClick={() => handleSelectedFaces('confirm')} style={{ color: '#10b981' }}><UserCheck size={16} /> Correct</button>
                  <button className="btn btn-ghost" data-testid="face-reject-selected" onClick={() => handleSelectedFaces('remove')} style={{ color: '#ef4444' }}><UserX size={16} /> Not this person</button>
                  <button className="btn btn-ghost" data-testid="face-ignore-selected" onClick={() => handleSelectedFaces('ignore')} title="Hide these faces and never use them for recognition"><Ban size={16} /> Ignore</button>
                  <button className="btn btn-ghost" data-testid="face-reassign-selected" onClick={handleReassignSelected}><Users size={16} /> Reassign</button>
                  <button className="btn btn-ghost" onClick={() => setSelectedPhotoIds(new Set())}>Clear</button>
                </>
              ) : (
                <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>Tick the boxes, or press and drag across faces to select several (Shift+click for a range), then confirm or reject them together.</span>
              )}
              {/* The same four choices as on a card's hover icons, applied to every card at once. */}
              <div role="group" aria-label="What all cards show" style={{ display: 'flex', gap: '4px', marginLeft: 'auto' }}>
                {([
                  ['fullThumb', ImageIcon, 'Full thumbnail'],
                  ['zoomedThumb', Crop, 'Zoomed thumbnail (default)'],
                  ['fullOriginal', Maximize2, 'Full original photo (slower)'],
                  ['zoomedOriginal', ZoomIn, 'Zoomed original photo (slower)'],
                ] as const).map(([value, Icon, label]) => (
                  <button
                    key={value}
                    className={`btn btn-icon ${allFacesViewMode === value ? 'btn-primary' : 'btn-ghost'}`}
                    data-testid={`face-view-all-${value}`}
                    style={{ width: '30px', height: '30px', padding: 0 }}
                    title={`${label} on all photos`}
                    aria-label={`${label} on all photos`}
                    aria-pressed={allFacesViewMode === value}
                    onClick={() => { setAllFacesViewMode(value); setFaceViewModes({}); }}
                  >
                    <Icon size={15} />
                  </button>
                ))}
              </div>
            </div>
          <div ref={facesScrollRef} onMouseDown={facesMarquee.onMouseDown} data-testid="faces-scroll-area" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '24px' }}>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))',
                gap: '16px',
              }}
            >
              {visibleFaceItems.length === 0 && personPhotoItems.length > 0 && (
                <div data-testid="face-all-confirmed" style={{ gridColumn: '1 / -1', textAlign: 'center', padding: '40px 0', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                  Every face of {selectedPerson.name} is confirmed. Tick &ldquo;Show confirmed photos&rdquo; to see them.
                </div>
              )}
              {visibleFaceItems.map(({ photo, face }, cardIndex) => (
                <div
                  key={photo.id}
                  data-face-card={photo.id}
                  data-album-photo-id={photo.id}
                  style={{
                    position: 'relative',
                    backgroundColor: 'var(--bg-surface)',
                    borderRadius: 'var(--radius-md)',
                    outline: selectedPhotoIds.has(photo.id) ? '3px solid var(--accent-primary)' : 'none',
                    outlineOffset: '-1px',
                    border: face.isConfirmed
                      ? '2px solid var(--accent-emerald)'
                      : '1px solid var(--border-subtle)',
                    overflow: 'hidden',
                    boxShadow: 'var(--shadow-sm)',
                    display: 'flex',
                    flexDirection: 'column',
                  }}
                >
                  {/* Zoomed Face Container */}
                  {(() => {
                    const mode = faceViewModes[face.id] || allFacesViewMode;
                    const showOriginal = mode === 'fullOriginal' || mode === 'zoomedOriginal';
                    const showBox = mode === 'zoomedThumb' || mode === 'zoomedOriginal' ? face.box : undefined;
                    const isHovered = hoveredFaceCardId === face.id;
                    const overlayBtnStyle = (active: boolean): React.CSSProperties => ({
                      width: '24px',
                      height: '24px',
                      borderRadius: 'var(--radius-sm)',
                      border: 'none',
                      background: active ? 'rgba(59, 130, 246, 0.85)' : 'rgba(15, 23, 42, 0.75)',
                      color: 'white',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      padding: 0,
                    });
                    return (
                      <div
                        onClick={(e) => {
                          if (facesMarquee.suppressClick.current) return; // the click that ends a drag-select
                          if (e.shiftKey || e.ctrlKey || e.metaKey || selectedPhotoIds.size > 0) tickFaceCard(cardIndex, photo.id, visibleFaceItems.map((it) => it.photo.id), e.shiftKey);
                          else onSelectPhoto(photo, personPhotos, selectedPerson.id);
                        }}
                        onMouseEnter={() => setHoveredFaceCardId(face.id)}
                        onMouseLeave={() => setHoveredFaceCardId((curr) => (curr === face.id ? null : curr))}
                        style={{
                          height: '210px',
                          cursor: 'pointer',
                          position: 'relative',
                          overflow: 'hidden',
                          backgroundColor: '#0f172a',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <FaceAvatar
                          photo={photo}
                          face={face}
                          box={showBox}
                          preferOriginal={showOriginal}
                          sharpCrop={mode === 'zoomedThumb'}
                          size={210}
                          borderRadius="0px"
                        />

                        <div
                          data-marquee-start
                          data-testid="face-checkbox"
                          role="checkbox"
                          aria-checked={selectedPhotoIds.has(photo.id)}
                          aria-label={`Select face in ${photo.fileName}`}
                          onClick={(e) => { e.stopPropagation(); if (!facesMarquee.suppressClick.current) tickFaceCard(cardIndex, photo.id, visibleFaceItems.map((it) => it.photo.id), e.shiftKey); }}
                          title={selectedPhotoIds.has(photo.id) ? 'Deselect this face' : 'Select this face (Shift+click for a range; press and drag across faces to select several)'}
                          style={{
                            position: 'absolute', top: '8px', left: '8px', zIndex: 15, width: '26px', height: '26px', borderRadius: '6px',
                            display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
                            backgroundColor: selectedPhotoIds.has(photo.id) ? 'var(--accent-primary)' : 'rgba(15, 23, 42, 0.85)',
                            border: selectedPhotoIds.has(photo.id) ? 'none' : '2px solid rgba(255, 255, 255, 0.9)', boxShadow: '0 2px 8px rgba(0,0,0,0.6)',
                            color: 'white', fontSize: '16px', fontWeight: 800, lineHeight: 1,
                          }}
                        >
                          {selectedPhotoIds.has(photo.id) ? '✓' : ''}
                        </div>

                        {face.isConfirmed && (
                          <div
                            style={{
                              position: 'absolute',
                              top: '8px',
                              left: '38px',
                              background: 'rgba(16, 185, 129, 0.9)',
                              color: 'white',
                              padding: '2px 8px',
                              borderRadius: 'var(--radius-full)',
                              fontSize: '11px',
                              fontWeight: 700,
                              display: 'flex',
                              alignItems: 'center',
                              gap: '4px',
                              boxShadow: '0 2px 6px rgba(0,0,0,0.4)',
                            }}
                          >
                            <CheckCircle2 size={12} />
                            <span>Verified</span>
                          </div>
                        )}

                        {/* Hover overlay: pick what this card shows, or set it as the cover photo */}
                        {isHovered && (
                          <div
                            style={{ position: 'absolute', top: '8px', right: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              style={overlayBtnStyle(mode === 'fullThumb')}
                              title="Full thumbnail (whole photo, cached size)"
                              onClick={() => setFaceViewModes((m) => ({ ...m, [face.id]: 'fullThumb' }))}
                            >
                              <ImageIcon size={13} />
                            </button>
                            <button
                              style={overlayBtnStyle(mode === 'zoomedThumb')}
                              title="Zoomed thumbnail (face crop, cached size) — default"
                              onClick={() => setFaceViewModes((m) => ({ ...m, [face.id]: 'zoomedThumb' }))}
                            >
                              <Crop size={13} />
                            </button>
                            <button
                              style={overlayBtnStyle(mode === 'fullOriginal')}
                              title="Full original photo (whole photo, full resolution)"
                              onClick={() => setFaceViewModes((m) => ({ ...m, [face.id]: 'fullOriginal' }))}
                            >
                              <Maximize2 size={13} />
                            </button>
                            <button
                              style={overlayBtnStyle(mode === 'zoomedOriginal')}
                              title="Zoomed original photo (face crop, full resolution)"
                              onClick={() => setFaceViewModes((m) => ({ ...m, [face.id]: 'zoomedOriginal' }))}
                            >
                              <ZoomIn size={13} />
                            </button>
                            <button
                              style={overlayBtnStyle(selectedPerson.coverFaceId === face.id)}
                              title={`Set as cover photo for ${selectedPerson.name}`}
                              onClick={() => {
                                libraryStore.setPersonCover(selectedPerson.id, photo.id, face.id);
                                notify('success', `Set as cover photo for ${selectedPerson.name}.`);
                              }}
                            >
                              <Camera size={13} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Card Curation Footer: YES / NO Buttons */}
                  <div
                    style={{
                      padding: '10px 14px',
                      backgroundColor: 'var(--bg-surface-elevated)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '10px',
                    }}
                  >
                    <div
                      onClick={() => window.electronAPI?.openItemInFolder?.(photo.filePath)}
                      style={{
                        fontSize: '0.78rem',
                        color: 'var(--text-muted)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        cursor: 'pointer',
                      }}
                      title={`Open ${photo.fileName} in File Explorer`}
                      onMouseEnter={(e) => (e.currentTarget.style.color = 'var(--accent-primary)')}
                      onMouseLeave={(e) => (e.currentTarget.style.color = 'var(--text-muted)')}
                    >
                      <FolderOpen size={12} style={{ flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{photo.fileName}</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      {/* YES Button */}
                      <button
                        className="btn"
                        style={{
                          width: '44px',
                          height: '44px',
                          borderRadius: 'var(--radius-md)',
                          backgroundColor: face.isConfirmed ? '#10b981' : 'rgba(16, 185, 129, 0.15)',
                          color: face.isConfirmed ? '#ffffff' : '#10b981',
                          border: '2px solid #10b981',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: 0,
                          cursor: 'pointer',
                          transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                          boxShadow: face.isConfirmed ? '0 0 14px rgba(16, 185, 129, 0.5)' : 'none',
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.boxShadow = '0 0 18px rgba(16, 185, 129, 0.85)';
                          e.currentTarget.style.transform = 'scale(1.08)';
                          if (!face.isConfirmed) e.currentTarget.style.backgroundColor = 'rgba(16, 185, 129, 0.3)';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.boxShadow = face.isConfirmed ? '0 0 14px rgba(16, 185, 129, 0.5)' : 'none';
                          e.currentTarget.style.transform = 'scale(1)';
                          if (!face.isConfirmed) e.currentTarget.style.backgroundColor = 'rgba(16, 185, 129, 0.15)';
                        }}
                        onClick={(e) => handleConfirmFace(face.id, e)}
                        title={`Yes, this is ${selectedPerson.name}`}
                      >
                        <Check size={24} strokeWidth={3} />
                      </button>

                      {/* NO Button */}
                      <button
                        className="btn"
                        style={{
                          width: '44px',
                          height: '44px',
                          borderRadius: 'var(--radius-md)',
                          backgroundColor: 'rgba(239, 68, 68, 0.15)',
                          color: '#ef4444',
                          border: '2px solid #ef4444',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          padding: 0,
                          cursor: 'pointer',
                          transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.boxShadow = '0 0 18px rgba(239, 68, 68, 0.85)';
                          e.currentTarget.style.transform = 'scale(1.08)';
                          e.currentTarget.style.backgroundColor = 'rgba(239, 68, 68, 0.3)';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.boxShadow = 'none';
                          e.currentTarget.style.transform = 'scale(1)';
                          e.currentTarget.style.backgroundColor = 'rgba(239, 68, 68, 0.15)';
                        }}
                        onClick={(e) => handleUnassignFace(face.id, selectedPerson.name, e)}
                        title={`No, not ${selectedPerson.name}`}
                      >
                        <X size={24} strokeWidth={3} />
                      </button>

                      {/* IGNORE Button */}
                      <button
                        className="btn btn-secondary"
                        data-testid="face-ignore"
                        style={{ width: '44px', height: '44px', borderRadius: 'var(--radius-md)', padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}
                        onClick={(e) => handleIgnoreFace(face.id, e)}
                        title="Ignore this face: hide it and never use it for recognition"
                        aria-label="Ignore this face"
                      >
                        <Ban size={20} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <MarqueeBox rect={facesMarquee.marquee} />
          </div>
          </div>
        )}

        {/* Reassign Face Modal */}
        {reassignTarget && (
          <ReassignFaceModal
            face={reassignTarget.face}
            photo={reassignTarget.photo}
            currentPersonName={reassignTarget.currentPersonName}
            people={people}
            faceIds={reassignTarget.faceIds}
            onSuccess={() => { if (reassignTarget.faceIds) setSelectedPhotoIds(new Set()); }}
            onClose={() => setReassignTarget(null)}
          />
        )}

        {/* Change Cover Face Modal */}
        {personForCoverModal && (
          <ChangeCoverFaceModal
            person={personForCoverModal}
            photos={photos}
            onClose={() => setPersonForCoverModal(null)}
          />
        )}

        {/* Merge People Modal — the toolbar's "Merge" button on this
            person's-photos screen (below) sets mergeModalPair, but that
            modal was only ever rendered in the grid view's JSX further
            down, which this early return never reaches — so the dialog
            silently never appeared. Rendered here too so it actually shows. */}
        {personToDelete && <DeletePersonDialog personName={personToDelete.name} faceCount={personToDelete.faceCount} onConfirm={confirmDeletePerson} onCancel={() => setPersonToDelete(null)} />}
        {mergeModalPair && (
          <MergePeopleModal
            personA={mergeModalPair.personA}
            personB={mergeModalPair.personB}
            allPeople={people}
            photos={photos}
            onClose={() => setMergeModalPair(null)}
            onSuccess={(keptId) => { setMergeModalPair(null); setSelectedPersonId(keptId); }}
          />
        )}
      </div>
    );
  }

  // ================= 2. All People Grid View =================
  // Shared JSX built once, arranged differently for desktop vs mobile below —
  // same reasoning as GalleryView's titleBlock/filterChips extraction: this
  // header used to let Merge/Detect Faces/Reset & Rescan overflow off the
  // right edge (no flexWrap, fixed height:56px) on a narrow screen.
  const peopleTitleBlock = (
    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexShrink: 0, minWidth: isMobile ? 0 : undefined, overflow: isMobile ? 'hidden' : undefined }}>
      <Users size={20} color="#ec4899" style={isMobile ? { flexShrink: 0 } : undefined} />
      <h2 style={{
        fontSize: '1.1rem',
        fontWeight: 700,
        overflow: isMobile ? 'hidden' : undefined,
        textOverflow: isMobile ? 'ellipsis' : undefined,
        whiteSpace: isMobile ? 'nowrap' : undefined,
      }}>
        People & Faces
      </h2>
      <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', flexShrink: 0 }}>
        ({people.length} recognized)
      </span>
    </div>
  );

  const peopleSearchInput = people.length > 0 ? (
    <div style={{ position: 'relative', flex: 1, maxWidth: isMobile ? undefined : '360px' }}>
      <Search
        size={14}
        color="var(--text-muted)"
        style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }}
      />
      <input
        type="text"
        value={peopleSearchQuery}
        onChange={(e) => setPeopleSearchQuery(e.target.value)}
        onKeyDown={(e) => e.stopPropagation()}
        placeholder="Search people by name..."
        className="input"
        style={{ width: '100%', fontSize: isMobile ? '1rem' : '0.82rem', padding: isMobile ? '10px 10px 10px 30px' : '6px 10px 6px 30px' }}
      />
    </div>
  ) : null;

  const showAllPeopleToggle = (
    <button
      className={`btn ${showAllPeople ? 'btn-primary' : 'btn-secondary'}`}
      onClick={() => setShowAllPeople((v) => !v)}
      style={{ fontSize: '0.8rem' }}
      title={showAllPeople ? 'Hide people with 2 or fewer photos' : 'Show every recognized person, including low/zero-photo ones'}
    >
      <span>{showAllPeople ? 'Show Fewer' : 'Show All'}</span>
    </button>
  );

  const showHiddenToggle = hiddenCount > 0 ? (
    <button
      className={`btn ${showHiddenPeople ? 'btn-primary' : 'btn-secondary'}`}
      onClick={() => setShowHiddenPeople((v) => !v)}
      style={{ fontSize: '0.8rem' }}
      title={showHiddenPeople ? 'Leave out the people you hid' : 'Also show the people you hid as not important'}
    >
      {showHiddenPeople ? <EyeOff size={15} /> : <Eye size={15} />}
      <span>{showHiddenPeople ? 'Hide' : 'Show'} Hidden ({hiddenCount})</span>
    </button>
  ) : null;

  const mergePeopleButton = people.length >= 2 ? (
    <button
      className={`btn ${isMergeMode ? 'btn-primary' : 'btn-secondary'}`}
      onClick={() => {
        setIsMergeMode(!isMergeMode);
        setMergeSelection([]);
      }}
      style={{ fontSize: '0.8rem' }}
    >
      <Merge size={15} />
      <span>{isMergeMode ? 'Cancel Merge' : 'Merge People'}</span>
    </button>
  ) : null;

  const confirmMergeButton = (isMergeMode && mergeSelection.length === 2) ? (
    <button className="btn btn-primary" onClick={handleExecuteMerge} style={{ fontSize: '0.8rem' }}>
      Confirm Merge
    </button>
  ) : null;

  const detectFacesButton = (
    <button
      className="btn btn-secondary"
      onClick={onTriggerFaceDetection}
      disabled={isDetectingFaces}
      style={{ fontSize: '0.8rem' }}
    >
      <Sparkles size={15} color="#ec4899" />
      <span>{isDetectingFaces ? 'Scanning...' : 'Detect Faces'}</span>
    </button>
  );

  const resetRescanButton = (people.length > 0 || photos.length > 0) ? (
    <button
      className="btn btn-ghost"
      onClick={() => {
        const confirmed = window.confirm(
          'Reset all people data and restart face detection from scratch?\n\nThis will remove all recognized people, face clusters, and manual tags, and re-scan your photos using the face detection engine.'
        );
        if (confirmed) {
          if (onResetAndRescan) {
            onResetAndRescan();
          } else {
            libraryStore.resetAllPeopleAndFaces();
            onTriggerFaceDetection();
          }
        }
      }}
      disabled={isDetectingFaces}
      style={{ fontSize: '0.8rem', color: 'var(--accent-rose)', gap: '6px' }}
      title="Remove all people related data and restart face detection"
    >
      <RotateCcw size={14} />
      <span>Reset & Rescan</span>
    </button>
  ) : null;

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Header Bar */}
      {isMobile ? (
        <div style={{ borderBottom: '1px solid var(--border-subtle)' }}>
          {/* Row 1: title + a single toggle for Merge/Detect Faces/Reset, so
              the persistent bar stays one compact row. */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '10px 12px' }}>
            {peopleTitleBlock}
            <button
              className={`btn ${showGridTools ? 'btn-primary' : 'btn-ghost'} btn-icon`}
              onClick={() => setShowGridTools((v) => !v)}
              style={{ width: '34px', height: '34px', flexShrink: 0 }}
              title="More options"
              aria-expanded={showGridTools}
            >
              <MoreVertical size={18} />
            </button>
          </div>

          {/* Row 2: search, full width instead of capped at 360px. */}
          {peopleSearchInput && (
            <div style={{ padding: '0 12px 10px' }}>
              {peopleSearchInput}
            </div>
          )}

          {/* Collapsed by default: Merge/Confirm Merge/Detect Faces/Reset &
              Rescan, only taking up space when the user actually asks. */}
          {showGridTools && (
            <div style={{
              padding: '10px 12px',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              borderTop: '1px solid var(--border-subtle)',
              backgroundColor: 'var(--bg-surface-elevated)',
            }}>
              {showAllPeopleToggle}
              {showHiddenToggle}
              {mergePeopleButton}
              {confirmMergeButton}
              {detectFacesButton}
              {resetRescanButton}
            </div>
          )}
        </div>
      ) : (
        <div style={{
          height: '56px',
          padding: '0 24px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '16px',
          borderBottom: '1px solid var(--border-subtle)',
        }}>
          {peopleTitleBlock}
          {peopleSearchInput}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            {showAllPeopleToggle}
            {showHiddenToggle}
            {mergePeopleButton}
            {confirmMergeButton}
            {detectFacesButton}
            {resetRescanButton}
          </div>
        </div>
      )}

      {/* People Grid */}
      <div ref={peopleScrollRef} style={{ flex: 1, overflowY: 'auto', padding: '24px' }}>
        {people.length === 0 ? (
          !libraryStore.getState().isInitialized ? (
            <div style={{
              height: '70%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
              gap: '14px',
            }}>
              <div
                className="spinner"
                style={{
                  width: '36px',
                  height: '36px',
                  border: '3px solid rgba(236, 72, 153, 0.2)',
                  borderTopColor: '#ec4899',
                  borderRadius: '50%',
                  animation: 'spin 1s linear infinite',
                }}
              />
              <span style={{ color: 'var(--text-muted)', fontSize: '0.95rem' }}>Loading recognized people...</span>
            </div>
          ) : isDetectingFaces ? (
            <div style={{
              height: '70%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
            }}>
              <div style={{
                width: '64px',
                height: '64px',
                borderRadius: 'var(--radius-full)',
                backgroundColor: 'rgba(236, 72, 153, 0.15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: '16px',
                color: '#ec4899',
              }}>
                <Sparkles size={32} className="animate-spin" />
              </div>
              <h3 style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '6px' }}>
                Detecting & Grouping Faces...
              </h3>
              <p style={{ color: 'var(--text-secondary)', maxWidth: '400px', fontSize: '0.85rem' }}>
                Face recognition is scanning photos, extracting biometric vectors, and clustering recognized individuals. People albums will appear automatically as faces are identified.
              </p>
            </div>
          ) : (
            <div style={{
              height: '70%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              textAlign: 'center',
            }}>
              <div style={{
                width: '64px',
                height: '64px',
                borderRadius: 'var(--radius-full)',
                backgroundColor: 'rgba(236, 72, 153, 0.12)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                marginBottom: '16px',
                color: '#ec4899',
              }}>
                <Users size={32} />
              </div>
              <h3 style={{ fontSize: '1.2rem', fontWeight: 700, marginBottom: '6px' }}>
                No Faces Recognized Yet
              </h3>
              <p style={{ color: 'var(--text-muted)', maxWidth: '400px', fontSize: '0.85rem', marginBottom: '20px' }}>
                Run local on-device face recognition on your library. Our AI will automatically detect faces, compute 128-D biometric embeddings, and group them into people virtual albums.
              </p>
              <button
                className="btn btn-primary"
                onClick={onTriggerFaceDetection}
                disabled={isDetectingFaces || photos.length === 0}
              >
                <Sparkles size={16} />
                <span>Run Face Detection</span>
              </button>
            </div>
          )
        ) : filteredPeople.length === 0 ? (
          <div style={{
            height: '50%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            textAlign: 'center',
            gap: '10px',
          }}>
            <Search size={28} color="var(--text-muted)" />
            <span style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
              {peopleSearchQuery.trim() ? `No people match "${peopleSearchQuery}".` : 'No people to show. Try Show All or Show Hidden.'}
            </span>
          </div>
        ) : (
          <VirtualCardGrid
            items={filteredPeople}
            getKey={(p) => p.id}
            scrollRef={peopleScrollRef}
            rowHeight={PEOPLE_CARD_HEIGHT}
            minColWidth={180}
            gap={20}
            onWindowChange={(start, end) =>
              prefetchAvatarSprites(
                filteredPeople
                  .slice(start, end + AVATAR_PREFETCH_AHEAD)
                  .filter((p) => p.coverFaceId)
                  .map((p) => ({ personId: p.id, cacheKey: p.coverFaceId! }))
              )
            }
            renderItem={(person) => {
              const { photo: coverPhoto, face: coverFace } = getCoverDetails(person);
              const isSelectedForMerge = mergeSelection.includes(person.id);
              const isEditingThisPerson = editingPersonId === person.id;

              return (
                <div
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest('.person-name-input-container')) {
                      return;
                    }
                    if (isMergeMode) {
                      toggleMergeSelect(person.id, e);
                    } else if (!isEditingThisPerson) {
                      setSelectedPersonId(person.id);
                    }
                  }}
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderRadius: 'var(--radius-lg)',
                    padding: '20px 16px',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    textAlign: 'center',
                    cursor: isEditingThisPerson ? 'default' : 'pointer',
                    border: isSelectedForMerge
                      ? '2px solid var(--accent-primary)'
                      : '1px solid var(--border-subtle)',
                    boxShadow: isSelectedForMerge ? 'var(--shadow-glow)' : 'var(--shadow-sm)',
                    transition: 'all var(--transition-fast)',
                    position: 'relative',
                    height: '100%',
                    boxSizing: 'border-box',
                    opacity: person.isHidden ? 0.55 : 1,
                  }}
                >
                  <button
                    className="btn btn-ghost btn-icon"
                    style={{ position: 'absolute', top: '6px', right: '6px', width: isMobile ? '40px' : '28px', height: isMobile ? '40px' : '28px', padding: 0, color: 'var(--text-muted)' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      libraryStore.setPersonHidden(person.id, !person.isHidden);
                      setMergeSelection((prev) => prev.filter((id) => id !== person.id));
                    }}
                    title={person.isHidden ? `Unhide ${person.name}` : `Hide ${person.name} (not important)`}
                    aria-label={person.isHidden ? `Unhide ${person.name}` : `Hide ${person.name}`}
                  >
                    {person.isHidden ? <Eye size={15} /> : <EyeOff size={15} />}
                  </button>
                  {/* Zoomed Face Avatar with Change Cover Action */}
                  <div style={{
                    position: 'relative',
                    width: '110px',
                    height: '110px',
                    borderRadius: 'var(--radius-full)',
                    overflow: 'hidden',
                    backgroundColor: 'var(--bg-surface-elevated)',
                    border: '3px solid var(--border-subtle)',
                    marginBottom: '14px',
                    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.3)',
                  }}>
                    <FaceAvatar
                      photo={coverPhoto}
                      face={coverFace}
                      box={coverFace?.box}
                      size={110}
                      alt={person.name}
                      personId={person.id}
                      preferOriginal
                      preferSprite
                      coverKey={person.coverFaceId}
                    />
                    <button
                      className="btn btn-ghost btn-icon"
                      style={{
                        position: 'absolute',
                        bottom: '4px',
                        right: '4px',
                        width: '34px',
                        height: '34px',
                        borderRadius: 'var(--radius-full)',
                        backgroundColor: 'rgba(15, 23, 42, 0.9)',
                        border: '1px solid rgba(255, 255, 255, 0.3)',
                        color: 'white',
                        padding: 0,
                        boxShadow: '0 2px 8px rgba(0,0,0,0.6)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPersonForCoverModal(person);
                      }}
                      title={`Change ${person.name}'s cover photo / best face`}
                    >
                      <Camera size={16} />
                    </button>
                  </div>

                  {/* Name Editing & Display */}
                  {isEditingThisPerson ? (
                    <PersonNameInput
                      initialValue={person.name}
                      onSave={(val) => handleSaveRename(person.id, val)}
                      onCancel={() => setEditingPersonId(null)}
                      isLarge={false}
                    />
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '8px',
                        maxWidth: '100%',
                        padding: '2px 6px',
                        borderRadius: 'var(--radius-sm)',
                      }}
                      onClick={(e) => handleStartRename(person, e)}
                      title="Click to rename"
                    >
                      <span style={{
                        fontSize: '1rem',
                        fontWeight: 700,
                        color: 'var(--text-primary)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}>
                        {person.name}
                      </span>
                      <button
                        className="btn btn-ghost btn-icon"
                        style={{ width: isMobile ? '40px' : '30px', height: isMobile ? '40px' : '30px', padding: 0 }}
                        onClick={(e) => handleStartRename(person, e)}
                        title="Rename"
                      >
                        <Edit2 size={16} color="var(--text-muted)" />
                      </button>
                    </div>
                  )}

                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    marginTop: '8px',
                    paddingTop: '6px',
                    borderTop: '1px solid rgba(255, 255, 255, 0.05)',
                  }}>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                      {person.photoCount} {person.photoCount === 1 ? 'photo' : 'photos'}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      {people.length >= 2 && (
                        <button
                          className="btn btn-ghost"
                          style={{ padding: '2px 8px', fontSize: '0.72rem', gap: '4px', height: '24px' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMergeModalPair({ personA: person });
                          }}
                          title={`Merge ${person.name} with another person`}
                        >
                          <Merge size={12} color="#ec4899" />
                          <span>Merge</span>
                        </button>
                      )}
                      <button
                        className="btn btn-ghost btn-icon"
                        style={{ width: isMobile ? '40px' : '24px', height: isMobile ? '40px' : '24px', padding: 0, color: 'var(--accent-rose)' }}
                        onClick={(e) => handleDeletePerson(person.id, person.name, e)}
                        title={`Delete ${person.name} and unassign all detections`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </div>
              );
            }}
          />
        )}
      </div>

      {/* Merge People Modal ("Merge both people from people list") */}
      {personToDelete && <DeletePersonDialog personName={personToDelete.name} faceCount={personToDelete.faceCount} onConfirm={confirmDeletePerson} onCancel={() => setPersonToDelete(null)} />}
      {mergeModalPair && (
        <MergePeopleModal
          personA={mergeModalPair.personA}
          personB={mergeModalPair.personB}
          allPeople={people}
          photos={photos}
          onClose={() => {
            setMergeModalPair(null);
            setMergeSelection([]);
            setIsMergeMode(false);
          }}
          onSuccess={() => {
            setMergeModalPair(null);
            setMergeSelection([]);
            setIsMergeMode(false);
          }}
        />
      )}

      {/* Change Cover Face Modal */}
      {personForCoverModal && (
        <ChangeCoverFaceModal
          person={personForCoverModal}
          photos={photos}
          onClose={() => setPersonForCoverModal(null)}
        />
      )}
    </div>
  );
};
