// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('reassignFacesToPerson: moving several selected photos to somebody else', () => {
  let store: any;

  beforeEach(async () => {
    (globalThis as any).window = { addEventListener: () => {}, electronAPI: { loadLibraryData: async () => null, saveLibraryData: async () => true } };
    vi.resetModules();
    const mod: any = await import('../../src/renderer/src/services/libraryStore');
    store = new mod.LibraryManager();
    const face = (id: string, photoId: string, personId: string) => ({ id, photoId, personId, box: { x: 0, y: 0, width: 10, height: 10 }, descriptor: [], confidence: 1 });
    const faces = [face('f1', 'p1', 'a'), face('f2', 'p2', 'a'), face('f3', 'p3', 'a'), face('g3', 'p3', 'b')];
    store.state.faces = faces;
    store.state.photos = ['p1', 'p2', 'p3'].map((id) => ({ id, filePath: `C:\\${id}.jpg`, fileName: `${id}.jpg`, faces: faces.filter((f) => f.photoId === id) }));
    store.state.people = [
      { id: 'a', name: 'Mia', faceCount: 3, photoCount: 3, createdAt: '' },
      { id: 'b', name: 'Rob', faceCount: 1, photoCount: 1, createdAt: '' },
    ];
  });
  afterEach(async () => {
    await store.backgroundClusterChain;
    if (store.saveDebounceTimer) clearTimeout(store.saveDebounceTimer);
    delete (globalThis as any).window;
  });

  it('moves the faces, makes one unknown where the target is already in the photo, and re-clusters once', async () => {
    const recluster = vi.spyOn(store, 'queueBackgroundRecluster').mockImplementation(() => {});
    const photosBefore = store.state.photos;
    const r = await store.reassignFacesToPerson(['f1', 'f2', 'f3'], 'b');
    expect([r.moved, r.unknown, r.failed]).toEqual([2, 1, 0]);
    expect(store.state.faces.map((f: any) => f.personId)).toEqual(['b', 'b', undefined, 'b']);
    expect(store.state.people.map((p: any) => [p.id, p.faceCount])).toEqual([['a', 0], ['b', 3]]); // a named person is kept even when empty
    expect(store.state.photos).not.toBe(photosBefore);
    expect(recluster).toHaveBeenCalledTimes(1);
  });

  it('creates a new name only once', async () => {
    vi.spyOn(store, 'queueBackgroundRecluster').mockImplementation(() => {});
    await store.reassignFacesToPerson(['f1', 'f2'], 'Alex');
    const created = store.state.people.filter((p: any) => p.name === 'Alex');
    expect(created).toHaveLength(1);
    expect(created[0].faceCount).toBe(2);
  });
});
