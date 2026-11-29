import { describe, it, expect } from 'vitest';
import { snapshotPeopleAndFaces, rebaseClusterResult, mergeServerPeople } from '../../src/renderer/src/services/peopleMerge';

const person = (id: string, name: string) => ({ id, name, faceCount: 1, photoCount: 1, createdAt: '' });
const face = (id: string, personId?: string) => ({ id, photoId: `p_${id}`, box: { x: 0, y: 0, width: 1, height: 1 }, descriptor: [], confidence: 1, personId });

describe('edits made while clustering runs', () => {
  it('keeps a rename, a new person and a reassigned face over the older answer', () => {
    const faces = [face('f1', 'a'), face('f2', 'b')];
    const people = [person('a', 'Person 1'), person('b', 'Person 2')];
    const before = snapshotPeopleAndFaces(faces, people);
    const answer = { people: people.map((p) => ({ ...p })), updatedFaces: faces.map((f) => ({ ...f })) };

    people[0].name = 'Bea'; // renamed in place
    people.push(person('s', 'Alex Doe'));
    faces[1].personId = 's';

    const r = rebaseClusterResult(answer, before, faces, people);
    expect(r.people.map((p) => p.name).sort()).toEqual(['Alex Doe', 'Bea', 'Person 2']);
    expect(r.updatedFaces.find((f) => f.id === 'f2')?.personId).toBe('s');
    expect(r.people.find((p) => p.id === 's')?.faceCount).toBe(1);
  });

  it('does not bring back a person merged away meanwhile', () => {
    const faces = [face('f1', 'a'), face('f2')];
    const people = [person('a', 'A'), person('b', 'Person 2')];
    const before = snapshotPeopleAndFaces(faces, people);
    const answer = { people, updatedFaces: [faces[0], face('f2', 'b')] };
    const r = rebaseClusterResult(answer, before, faces, [people[0]]);
    expect(r.people.map((p) => p.id)).toEqual(['a']);
    expect(r.updatedFaces[1].personId).toBeUndefined();
  });

  it('keeps unsaved people edits when face detection answers', () => {
    const merged = mergeServerPeople(
      [person('a', 'Person 1'), person('gone', 'Person 2'), person('new', 'Person 3')],
      [person('a', 'Bea'), person('s', 'Alex Doe')],
      new Set(['a', 'gone']),
    );
    expect(merged.map((p) => p.name)).toEqual(['Bea', 'Alex Doe', 'Person 3']);
  });
});
