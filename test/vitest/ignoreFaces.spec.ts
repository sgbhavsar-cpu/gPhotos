// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { clusterFaces as mainCluster } from '../../src/main/services/faceClustering';
import { clusterFaces as rendererCluster } from '../../src/renderer/src/services/clustering';
import { IGNORED_FACE_PERSON_ID } from '../../src/types';

const face = (id: string, photoId: string, personId?: string): any => ({ id, photoId, personId, isConfirmed: false, box: { x: 0, y: 0, width: 100, height: 100 }, descriptor: [1, 0, 0], confidence: 0.9 });

describe('ignored faces', () => {
  afterEach(() => { delete (globalThis as any).window; });

  it('belong to nobody, remove an emptied "Person N", stay ignored after startup and re-grouping, and can be restored', async () => {
    (globalThis as any).window = { addEventListener: () => {}, electronAPI: { loadLibraryData: async () => null, saveLibraryData: async () => true } };
    vi.resetModules();
    const { LibraryManager } = await import('../../src/renderer/src/services/libraryStore');
    const store: any = new LibraryManager();
    const faces = [face('f1', 'p1', 'crowd'), face('f2', 'p2', 'ann')];
    store.state.people = [{ id: 'crowd', name: 'Person 7', faceCount: 1, photoCount: 1, createdAt: '' }, { id: 'ann', name: 'Ann', faceCount: 1, photoCount: 1, createdAt: '' }];
    store.state.faces = faces;
    store.state.photos = faces.map((f) => ({ id: f.photoId, filePath: `C:\\${f.photoId}.jpg`, fileName: `${f.photoId}.jpg`, faces: [f] }));

    expect(store.ignoreFaces(['f1'])).toBe(1);
    expect(faces[0]).toMatchObject({ personId: IGNORED_FACE_PERSON_ID, isConfirmed: true });
    expect(store.state.people.map((p: any) => p.name)).toEqual(['Ann']);

    await store.reconcilePeopleAndFaces();
    store.queueBackgroundRecluster();
    await store.backgroundClusterChain;
    await store.removeUnknownFacesFromPhoto('p1');
    expect(store.state.people.map((p: any) => p.name)).toEqual(['Ann']);
    expect(store.state.photos[0].faces[0].personId).toBe(IGNORED_FACE_PERSON_ID);

    expect(store.restoreIgnoredFaces('p1')).toBe(1);
    expect(store.state.photos[0].faces[0]).toMatchObject({ personId: undefined, isConfirmed: false });
    if (store.saveDebounceTimer) clearTimeout(store.saveDebounceTimer);
  });

  it.each([['main', mainCluster], ['window', rendererCluster]])('%s grouping never matches a new face to ignored ones', (_label, cluster: any) => {
    const ignored = { ...face('f1', 'p1', IGNORED_FACE_PERSON_ID), isConfirmed: true };
    const { people, updatedFaces } = cluster([ignored, face('f2', 'p2')], []);
    expect(updatedFaces[0].personId).toBe(IGNORED_FACE_PERSON_ID);
    expect(updatedFaces[1].personId).not.toBe(IGNORED_FACE_PERSON_ID);
    expect(people).toHaveLength(1);
  });
});
