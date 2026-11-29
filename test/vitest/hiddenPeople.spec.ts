import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { resetDbForTests } from '../../src/main/services/db';
import { upsertPeople, replaceAllPeople, getAllPeople } from '../../src/main/services/libraryRepository';

const person = (id: string, isHidden?: boolean) => ({ id, name: id, faceCount: 1, photoCount: 1, createdAt: '2026-01-01', isHidden });

describe('hidden people', () => {
  it('stay hidden (and can be unhidden) through both save paths', () => {
    resetDbForTests();
    process.env.GPHOTOS_TEST_DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gphotos_hidden_'));
    replaceAllPeople([person('a', true), person('b')]);
    expect(getAllPeople().map((p) => !!p.isHidden)).toEqual([true, false]);
    upsertPeople([person('a', false), person('b', true)]);
    expect(getAllPeople().map((p) => !!p.isHidden)).toEqual([false, true]);
  });
});
