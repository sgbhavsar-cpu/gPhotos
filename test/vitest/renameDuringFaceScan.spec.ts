import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Only detection and crop writing are faked; the crop write is where a scan gives up the thread, so a rename can land there.
vi.mock('../../src/main/services/faceDetectionWorkerClient', async (importOriginal) => ({ ...((await importOriginal()) as any), detectFaces: vi.fn() }));
vi.mock('../../src/main/services/faceCropService', async (importOriginal) => ({
  ...((await importOriginal()) as any), writeFaceCropsFromBuffer: vi.fn(), deleteFaceCrops: vi.fn(),
}));

import { detectFaces } from '../../src/main/services/faceDetectionWorkerClient';
import { writeFaceCropsFromBuffer } from '../../src/main/services/faceCropService';
import { resetDbForTests, setActiveLibrary, getDb } from '../../src/main/services/db';
import { getAllPeople, renamePerson } from '../../src/main/services/libraryRepository';
import { logger } from '../../src/main/services/logger';
import { detectFacesForPhoto, createFaceClusterCache } from '../../src/main/services/pipelineOrchestrator';

describe('renaming a person while a face scan is running', () => {
  let dir: string;
  afterEach(() => {
    resetDbForTests();
    delete process.env.GPHOTOS_TEST_DB_DIR;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });

  it('is not undone by the next photo of the same person', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos_rename_scan_'));
    process.env.GPHOTOS_TEST_DB_DIR = dir;
    resetDbForTests();
    setActiveLibrary(dir);
    const image = path.join(dir, 'x.jpg');
    fs.writeFileSync(image, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    vi.mocked(detectFaces).mockImplementation(async () => ({
      faces: [{ box: { x: 1, y: 1, width: 100, height: 100 }, confidence: 0.9, descriptor: [1, 0, 0] }], imageWidth: 640, imageHeight: 480,
    }) as any);
    const db = getDb();
    getAllPeople(); // opens the global database before the cache is built
    const cache = createFaceClusterCache(db);
    const scan = (id: string) => detectFacesForPhoto(
      { id, filePath: image, fileName: `${id}.jpg`, fileSize: 1, fileDate: '', dateTaken: '2026-01-01T00:00:00Z', year: 2026, month: 1, day: 1 },
      image, db, cache,
    );

    const info = vi.spyOn(logger, 'info');
    await scan('p1');
    vi.mocked(writeFaceCropsFromBuffer).mockImplementationOnce(async () => { renamePerson(getAllPeople()[0].id, 'Alex'); });
    await scan('p2'); // renamed while this photo's crops were being written
    await scan('p3');

    expect(getAllPeople().map((p) => [p.name, p.photoCount])).toEqual([['Alex', 3]]);
    // The one real change is logged once, with old and new name; scanning itself adds no noise.
    const logged = info.mock.calls.filter((c) => c[0] === 'PeopleNames').map((c) => c[1]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('"Person 1" -> "Alex"');
  });
});
