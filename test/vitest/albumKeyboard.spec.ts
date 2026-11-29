// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const albums = [
  { id: 'a1', title: 'Friends', photoIds: [], chapters: [] },
  { id: 'a2', title: 'Family', photoIds: [], chapters: [{ id: 'c1', title: 'Goa', photoIds: [] }, { id: 'c2', title: 'Surat', photoIds: [] }] },
] as any[];
vi.mock('../../src/renderer/src/services/libraryStore', () => ({
  getLocalPhotoUrl: () => '',
  libraryStore: { getState: () => ({ albums }), createAlbum: vi.fn() },
}));

import { AlbumChapterPickerModal } from '../../src/renderer/src/components/AlbumChapterPickerModal';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

const press = (key: string) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
const onScreen = (id: string) => !!document.querySelector(`[data-testid="${id}"]`);

describe('Add to Album with the keyboard only', () => {
  it('arrows and Enter pick an album and a chapter; Backspace and Escape go back, then close', () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    const host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root.render(React.createElement(AlbumChapterPickerModal, { title: 'Add', allPhotos: [], onConfirm, onClose })));

    press('Enter'); // nothing highlighted yet
    expect(onScreen('album-picker-input')).toBe(true);
    press('ArrowDown'); press('ArrowDown'); press('Enter'); // Family
    expect(document.activeElement?.getAttribute('data-testid')).toBe('chapter-select-input');

    press('Backspace'); // back to the albums
    expect(onScreen('album-picker-input')).toBe(true);
    press('ArrowDown'); press('ArrowDown'); press('Enter');
    press('Escape'); // back, not closed
    expect(onClose).not.toHaveBeenCalled();
    press('ArrowDown'); press('ArrowDown'); press('Enter');

    press('ArrowDown'); press('ArrowDown'); press('Enter'); // Others -> Goa -> Surat
    expect(onConfirm).toHaveBeenCalledWith(albums[1], 'c2');
    press('Escape'); press('Escape');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
