// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { clusterFaces as mainCluster } from '../../src/main/services/faceClustering';
import { clusterFaces as rendererCluster } from '../../src/renderer/src/services/clustering';

const face = (id: string, photoId: string, descriptor: number[], personId?: string): any => ({ id, photoId, descriptor, personId, box: { x: 0, y: 0, width: 100, height: 100 }, confidence: 0.9 });

describe('people never get a photo count without photos', () => {
  it('startup does not group unknown faces while only the first photo page is loaded', async () => {
    (globalThis as any).window = { addEventListener: () => {}, electronAPI: { loadLibraryData: async () => null, saveLibraryData: async () => true } };
    vi.resetModules();
    const { LibraryManager } = await import('../../src/renderer/src/services/libraryStore');
    const store: any = new LibraryManager();
    store.state.catalogMeta = { totalPhotos: 500, totalPages: 5 };
    store.state.photos = [{ id: 'p1', filePath: 'C:\\p1.jpg', fileName: 'p1.jpg', faces: [] }];
    store.state.people = [{ id: 'a', name: 'Mia', faceCount: 0, photoCount: 0, createdAt: '' }];
    store.state.faces = [face('f9', 'p400', [0, 1, 0]), face('f8', 'p401', [0, 1, 0])];
    await store.reconcilePeopleAndFaces();
    expect(store.state.people.map((p: any) => p.name)).toEqual(['Mia']);
    expect(store.state.faces.map((f: any) => f.personId)).toEqual([undefined, undefined]);
    if (store.saveDebounceTimer) clearTimeout(store.saveDebounceTimer);
    delete (globalThis as any).window;
  });

  it.each([['main', mainCluster], ['window', rendererCluster]])('%s grouping never takes over the id of a named person', (_label, cluster: any) => {
    // The face that started "Alex" was later removed from them and looks like nobody else.
    const named = { id: 'person_f1', name: 'Alex', faceCount: 1, photoCount: 1, createdAt: '' };
    const { people } = cluster([face('f2', 'p2', [1, 0, 0], 'person_f1'), face('f1', 'p1', [-1, 0, 0])], [named]);
    expect(people.map((p: any) => p.name)).toEqual(['Alex', 'Person 2']);
    expect(new Set(people.map((p: any) => p.id)).size).toBe(2);
  });
});
