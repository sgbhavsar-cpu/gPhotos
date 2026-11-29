import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../src/main/services/faceDetectionWorkerClient', async (importOriginal) => ({ ...((await importOriginal()) as any), detectFaces: vi.fn() }));
vi.mock('../../src/main/services/faceCropService', async (importOriginal) => ({
  ...((await importOriginal()) as any), writeFaceCropsFromBuffer: vi.fn(), deleteFaceCrops: vi.fn(),
}));

import { detectFaces } from '../../src/main/services/faceDetectionWorkerClient';
import { resetDbForTests, setActiveLibrary, getDb } from '../../src/main/services/db';
import { getAllPeople, getAllFaces, upsertPhoto, replaceFacesForPhoto } from '../../src/main/services/libraryRepository';
import { detectFacesForPhoto, createFaceClusterCache } from '../../src/main/services/pipelineOrchestrator';

describe('face scan with unknown faces already in the library', () => {
  let dir: string;
  afterEach(() => {
    resetDbForTests();
    delete process.env.GPHOTOS_TEST_DB_DIR;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });

  it.each([true, false])('never counts a face for a person without saving that face (shared cache: %s)', async (useCache) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos_phantom_'));
    process.env.GPHOTOS_TEST_DB_DIR = dir;
    resetDbForTests();
    setActiveLibrary(dir);
    const image = path.join(dir, 'x.jpg');
    fs.writeFileSync(image, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const box = { x: 1, y: 1, width: 100, height: 100 };
    const photo = (id: string) => ({ id, filePath: image, fileName: `${id}.jpg`, fileSize: 1, fileDate: '', dateTaken: '2026-01-01T00:00:00Z', year: 2026, month: 1, day: 1 });
    const db = getDb();
    getAllPeople();
    upsertPhoto(photo('old'), db);
    replaceFacesForPhoto('old', [{ id: 'old_face_0', photoId: 'old', box, confidence: 0.9, descriptor: [1, 0, 0] }], false, db); // unknown
    vi.mocked(detectFaces).mockImplementation(async () => ({ faces: [{ box, confidence: 0.9, descriptor: [1, 0, 0] }], imageWidth: 640, imageHeight: 480 }) as any);
    const cache = useCache ? createFaceClusterCache(db) : undefined;

    for (const id of ['p1', 'p2']) await detectFacesForPhoto(photo(id), image, db, cache);

    const faces = getAllFaces(db);
    expect(faces.find((f) => f.id === 'old_face_0')?.personId).toBeUndefined(); // an unknown face stays unknown
    for (const p of getAllPeople()) expect(p.photoCount).toBe(faces.filter((f) => f.personId === p.id).length);
    expect(getAllPeople().map((p) => p.photoCount)).toEqual([2]);
  });
});
