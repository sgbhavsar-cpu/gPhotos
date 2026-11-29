import React, { useState, useMemo, useEffect } from 'react';
import { useEscapeLayer } from '../services/escapeStack';
import { X, Merge, Check, Loader2 } from 'lucide-react';
import { Person, Photo } from '../../../types';
import { FaceAvatar } from './FaceAvatar';
import { PersonPicker } from './PersonPicker';
import { libraryStore } from '../services/libraryStore';
import { notifyError } from '../services/notifications';

interface MergePeopleModalProps {
  personA: Person;
  personB?: Person;
  allPeople: Person[];
  photos: Photo[];
  onClose: () => void;
  /** Called with the id of the person who remains after the merge. */
  onSuccess?: (keptPersonId: string) => void;
}

export const MergePeopleModal: React.FC<MergePeopleModalProps> = ({
  personA,
  personB: initialPersonB,
  allPeople = [],
  photos = [],
  onClose,
  onSuccess,
}) => {
  const candidatePeople = useMemo(
    () => (allPeople || []).filter((p) => p.id !== personA.id),
    [allPeople, personA]
  );

  // No arbitrary default: when the caller didn't fix the second person, the user picks one (search or click),
  // so a merge can never be confirmed against whoever happens to be first in the list.
  const [selectedPersonBId, setSelectedPersonBId] = useState<string>(initialPersonB?.id || '');

  const personB = useMemo(
    () => candidatePeople.find((p) => p.id === selectedPersonBId),
    [candidatePeople, selectedPersonBId]
  );

  // null = not chosen yet: keep B's name, unless that would replace a real name with an automatic "Person N".
  const [pickedName, setNameChoice] = useState<'A' | 'B' | 'custom' | null>(null);
  const isAutoName = (name: string) => /^Person(\s+\d+)?$/i.test(name);
  const nameChoice = pickedName ?? (personB && isAutoName(personB.name) && !isAutoName(personA.name) ? 'A' : 'B');
  const [customName, setCustomName] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // mergePeople now genuinely takes real wall-clock time (clustering runs on a Web Worker — see
  // CODE_REVIEW §55), so without a guard here a second Enter/submit click while the first merge is
  // still in flight could fire a second real merge call — same class of bug fixed in
  // ReassignFaceModal (§56), just via the Confirm button / onEnterOnSelected instead of PersonPicker.
  const [isMerging, setIsMerging] = useState(false);
  // Photos holding both people: B's face stays there and A's becomes unknown.
  const conflictCount = useMemo(() => (personB ? libraryStore.getMergeConflictPhotos(personA.id, personB.id).length : 0), [personA, personB]);

  // Find cover photos and faces
  const getCoverPhotoAndBox = (person: Person) => {
    const photo = photos.find(
      (p) => p.id === person.coverPhotoId || p.faces?.some((f) => f.personId === person.id)
    );
    const face = photo?.faces?.find(
      (f) => f.id === person.coverFaceId || f.personId === person.id
    );
    return { photo, face, box: face?.box };
  };

  // Each lookup scans every photo; memoize so typing a custom name doesn't rescan the library per keystroke.
  const coverA = useMemo(() => getCoverPhotoAndBox(personA), [photos, personA]);
  const coverB = useMemo(
    () => (personB ? getCoverPhotoAndBox(personB) : { photo: undefined, face: undefined, box: undefined }),
    [photos, personB]
  );

  useEscapeLayer(true, onClose);

  const handleMerge = (e: React.FormEvent) => {
    e.preventDefault();
    submitMerge();
  };

  const submitMerge = async () => {
    if (!personB || isMerging) return;

    let finalName = personA.name;
    if (nameChoice === 'B') finalName = personB.name;
    else if (nameChoice === 'custom') {
      if (!customName.trim()) {
        setErrorMessage('Please provide a name.');
        return;
      }
      finalName = customName.trim();
    }

    setIsMerging(true);
    let success = false;
    try {
      success = await libraryStore.mergePeople(personB.id, personA.id, finalName); // A is merged into B
    } catch (err) {
      setErrorMessage('Merge operation failed — see the error notice.');
      notifyError('Merge people', err);
      return;
    } finally {
      setIsMerging(false);
    }
    if (!success) {
      setErrorMessage('Merge operation could not be completed.');
      return;
    }

    if (onSuccess) onSuccess(personB.id);
    onClose();
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: 'rgba(5, 8, 15, 0.85)',
        backdropFilter: 'blur(8px)',
        zIndex: 2000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '520px',
          backgroundColor: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius-lg)',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.6)',
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            backgroundColor: 'var(--bg-surface-elevated)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div
              style={{
                width: '32px',
                height: '32px',
                borderRadius: 'var(--radius-full)',
                backgroundColor: 'rgba(236, 72, 153, 0.15)',
                color: '#ec4899',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Merge size={18} />
            </div>
            <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--text-primary)' }}>
              Merge People Virtual Albums
            </h3>
          </div>
          <button className="btn btn-ghost btn-icon" onClick={onClose} title="Close">
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <form onSubmit={handleMerge} style={{ padding: '24px 20px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
          {/* Select Person B if not fixed */}
          {!initialPersonB && candidatePeople.length > 0 && (
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '6px', color: 'var(--text-secondary)' }}>
                Select Person to Merge With {personA.name}:
              </label>
              <PersonPicker
                people={candidatePeople}
                photos={photos}
                selectedId={selectedPersonBId || null}
                onPick={(p) => {
                  setSelectedPersonBId(p.id);
                  setErrorMessage(null);
                }}
                // Enter picks the first match; Enter again on the already-picked person merges.
                onEnterOnSelected={() => submitMerge()}
                placeholder="Type a name and press Enter — or click a person"
                listMaxHeight={230}
                columnMinWidth={200}
                autoFocus
              />
            </div>
          )}

          {/* Side-by-side People Comparison */}
          {personB && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr auto 1fr',
                gap: '12px',
                alignItems: 'center',
                padding: '16px',
                backgroundColor: 'var(--bg-surface-elevated)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              {/* Person A */}
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '8px' }}>
                <div style={{ borderRadius: 'var(--radius-full)', overflow: 'hidden' }}>
                  <FaceAvatar photo={coverA.photo} face={coverA.face} box={coverA.box} size={68} alt={personA.name} />
                </div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-primary)' }}>{personA.name}</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{personA.photoCount} photos</div>
                </div>
              </div>

              {/* Merge Arrow */}
              <div
                style={{
                  width: '36px',
                  height: '36px',
                  borderRadius: 'var(--radius-full)',
                  backgroundColor: 'rgba(236, 72, 153, 0.1)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#ec4899',
                }}
              >
                <Merge size={18} />
              </div>

              {/* Person B */}
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: '8px' }}>
                <div style={{ borderRadius: 'var(--radius-full)', overflow: 'hidden' }}>
                  <FaceAvatar photo={coverB.photo} face={coverB.face} box={coverB.box} size={68} alt={personB.name} />
                </div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.9rem', color: 'var(--text-primary)' }}>{personB.name}</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{personB.photoCount} photos</div>
                </div>
              </div>
            </div>
          )}

          {/* Name Choice */}
          {personB && (
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 600, marginBottom: '8px', color: 'var(--text-secondary)' }}>
                Choose Final Name for Merged Person:
              </label>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '8px 12px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: nameChoice === 'A' ? 'rgba(59, 130, 246, 0.15)' : 'var(--bg-surface-elevated)',
                    border: nameChoice === 'A' ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                    cursor: 'pointer',
                    fontSize: '0.85rem',
                  }}
                >
                  <input
                    type="radio"
                    name="nameChoice"
                    checked={nameChoice === 'A'}
                    onChange={() => setNameChoice('A')}
                  />
                  <span>Keep: <strong>{personA.name}</strong></span>
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '8px 12px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: nameChoice === 'B' ? 'rgba(59, 130, 246, 0.15)' : 'var(--bg-surface-elevated)',
                    border: nameChoice === 'B' ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                    cursor: 'pointer',
                    fontSize: '0.85rem',
                  }}
                >
                  <input
                    type="radio"
                    name="nameChoice"
                    checked={nameChoice === 'B'}
                    onChange={() => setNameChoice('B')}
                  />
                  <span>Keep: <strong>{personB.name}</strong></span>
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '8px 12px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: nameChoice === 'custom' ? 'rgba(59, 130, 246, 0.15)' : 'var(--bg-surface-elevated)',
                    border: nameChoice === 'custom' ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                    cursor: 'pointer',
                    fontSize: '0.85rem',
                  }}
                >
                  <input
                    type="radio"
                    name="nameChoice"
                    checked={nameChoice === 'custom'}
                    onChange={() => setNameChoice('custom')}
                  />
                  <span>Use new custom name:</span>
                </label>

                {nameChoice === 'custom' && (
                  <input
                    type="text"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    onKeyDown={(e) => e.stopPropagation()}
                    placeholder="Enter merged name..."
                    className="input"
                    style={{ marginLeft: '26px', fontSize: '0.85rem' }}
                    autoFocus
                  />
                )}
              </div>
            </div>
          )}

          {personB && (
            <div
              data-testid="merge-summary"
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: '8px',
                fontSize: '0.8rem',
                color: 'var(--accent-emerald)',
                padding: '8px 12px',
                backgroundColor: 'rgba(16, 185, 129, 0.1)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              <Check size={16} style={{ flexShrink: 0, marginTop: '2px' }} />
              <span>
                All photos of {personA.name} move to {personB.name}.
                {conflictCount > 0 && ` Both are in ${conflictCount} photo${conflictCount === 1 ? '' : 's'}: there ${personB.name} stays and the face marked ${personA.name} becomes unknown.`}
              </span>
            </div>
          )}

          {errorMessage && (
            <div
              style={{
                fontSize: '0.8rem',
                color: 'var(--accent-rose)',
                padding: '8px 12px',
                backgroundColor: 'rgba(244, 63, 94, 0.12)',
                borderRadius: 'var(--radius-sm)',
              }}
            >
              {errorMessage}
            </div>
          )}

          {/* Footer Buttons */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose} style={{ fontSize: '0.85rem' }}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!personB || isMerging}
              style={{ fontSize: '0.85rem', padding: '8px 20px', gap: '6px' }}
            >
              {isMerging ? <Loader2 size={16} className="animate-spin" /> : <Merge size={16} />}
              <span>{isMerging ? 'Merging...' : 'Confirm & Merge'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
