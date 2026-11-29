// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';

// Startup loads every face once (storage:load) and every photo page carries its faces again. Listing a face twice made the
// next re-grouping see "two faces of Alex in one photo" and move the second copy to somebody else.
describe('a catalog page arriving after the face list', () => {
  it('does not list faces twice, so re-grouping moves nobody', async () => {
    (globalThis as any).window = { addEventListener: () => {}, electronAPI: { loadLibraryData: async () => null, saveLibraryData: async () => true } };
    vi.resetModules();
    const { LibraryManager } = await import('../../src/renderer/src/services/libraryStore');
    const store: any = new LibraryManager();
    const face = (n: number) => ({ id: `f${n}`, photoId: `p${n}`, personId: 'person_f1', box: { x: 0, y: 0, width: 100, height: 100 }, descriptor: [1, 0, 0], confidence: 0.9, isConfirmed: false });
    store.state.people = [{ id: 'person_f1', name: 'Alex', faceCount: 2, photoCount: 2, createdAt: '' }];
    store.state.faces = [face(1), face(2)];
    store.appendCatalogPage([1, 2].map((n) => ({ id: `p${n}`, filePath: `C:\\p${n}.jpg`, fileName: `p${n}.jpg`, faces: [face(n)] })));

    expect(store.state.faces.map((f: any) => f.id)).toEqual(['f1', 'f2']);
    expect(store.state.photos[0].faces[0]).toBe(store.state.faces[0]); // one object, so edits reach the saved photo

    store.queueBackgroundRecluster();
    await store.backgroundClusterChain;
    expect(store.state.photos.map((p: any) => p.faces[0].personId)).toEqual(['person_f1', 'person_f1']);
    expect(store.state.people.map((p: any) => [p.name, p.photoCount])).toEqual([['Alex', 2]]);
    if (store.saveDebounceTimer) clearTimeout(store.saveDebounceTimer);
    delete (globalThis as any).window;
  });
});
