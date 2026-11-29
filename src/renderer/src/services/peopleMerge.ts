// Background work (re-clustering, face detection) answers seconds after it was asked. Its answer describes the
// library as it WAS, so anything the user changed meanwhile (a rename, a new person, a reassigned face) must win.
import type { DetectedFace, Person } from '../../../types';

const faceKey = (f: DetectedFace) => `${f.personId ?? ''}|${f.isConfirmed ? 1 : 0}|${(f.rejectedPersonIds ?? []).join(',')}|${f.box?.x},${f.box?.y}`;
const personKey = (p: Person) => `${p.name}|${p.coverFaceId ?? ''}|${p.coverPhotoId ?? ''}|${p.isHidden ? 1 : 0}`;

export function snapshotPeopleAndFaces(faces: DetectedFace[], people: Person[]) {
  return {
    faces: new Map(faces.map((f) => [f.id, faceKey(f)])),
    people: new Map(people.map((p) => [p.id, personKey(p)])),
  };
}

/**
 * Re-applies on top of a clustering result everything that changed since `before` was taken.
 * `userFaceIds` are the faces whose current version replaced the result's.
 */
export function rebaseClusterResult(
  result: { people: Person[]; updatedFaces: DetectedFace[] },
  before: ReturnType<typeof snapshotPeopleAndFaces>,
  nowFaces: DetectedFace[],
  nowPeople: Person[]
): { people: Person[]; updatedFaces: DetectedFace[]; userFaceIds: Set<string> } {
  const faces = new Map(result.updatedFaces.map((f) => [f.id, f]));
  const people = new Map(result.people.map((p) => [p.id, p]));
  const userFaceIds = new Set<string>();
  const removedPeople = new Set<string>();
  let touched = false;

  const nowFaceIds = new Set<string>();
  for (const f of nowFaces) {
    nowFaceIds.add(f.id);
    if (before.faces.get(f.id) !== faceKey(f)) { faces.set(f.id, f); userFaceIds.add(f.id); touched = true; }
  }
  for (const id of before.faces.keys()) if (!nowFaceIds.has(id)) { faces.delete(id); touched = true; }

  const nowPeopleIds = new Set<string>();
  for (const p of nowPeople) {
    nowPeopleIds.add(p.id);
    if (before.people.get(p.id) !== personKey(p)) { people.set(p.id, p); touched = true; }
  }
  for (const id of before.people.keys()) {
    if (!nowPeopleIds.has(id)) { people.delete(id); removedPeople.add(id); touched = true; }
  }

  if (!touched) return { ...result, userFaceIds };

  const counts = new Map<string, { faces: number; photos: Set<string> }>();
  for (const f of faces.values()) {
    // The old answer may have handed a face to somebody merged away or deleted since.
    if (f.personId && removedPeople.has(f.personId) && !userFaceIds.has(f.id)) f.personId = undefined;
    if (!f.personId) continue;
    let c = counts.get(f.personId);
    if (!c) counts.set(f.personId, (c = { faces: 0, photos: new Set() }));
    c.faces++;
    c.photos.add(f.photoId);
  }
  return {
    people: Array.from(people.values(), (p) => ({ ...p, faceCount: counts.get(p.id)?.faces ?? 0, photoCount: counts.get(p.id)?.photos.size ?? 0 })),
    updatedFaces: Array.from(faces.values()),
    userFaceIds,
  };
}

/**
 * Face detection in the main process returns its stored people list. While the window still has unsaved people edits,
 * those edits win: keep the window's people (with the server's counts) and add only people it has never seen.
 * `savedIds` are the ids in the last successful save, so a just-deleted person is not brought back.
 */
export function mergeServerPeople(server: Person[], local: Person[], savedIds: Set<string>): Person[] {
  const byId = new Map(server.map((p) => [p.id, p]));
  const localIds = new Set(local.map((p) => p.id));
  return [
    ...local.map((p) => {
      const s = byId.get(p.id);
      return s ? { ...p, faceCount: s.faceCount, photoCount: s.photoCount } : p;
    }),
    ...server.filter((p) => !localIds.has(p.id) && !savedIds.has(p.id)),
  ];
}
