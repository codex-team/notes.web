import type { NoteId } from '@/domain/entities/Note';
import { renderElementScreenshot } from '@/infrastructure/utils/screenshot';

/** Styles of the temporary container that frames the editor snapshot for rendering */
const COVER_CONTAINER_STYLES: Partial<CSSStyleDeclaration> = {
  background: 'var(--base--bg-primary)',
  color: 'var(--base--text)',
  display: 'flex',
  justifyContent: 'center',
  width: '1200px',
  height: '900px',
  paddingTop: '100px',
};

/** Upload of the rendered cover */
type PublishCover = (id: NoteId, data: Blob) => Promise<void>;

/** Scheduler state */
interface UseNoteCoverComposableState {
  /**
   * Register the change of the note content: the cover is captured and uploaded once the save of that content succeeds
   * @param element - live editor element
   * @param saved - save of the changed content, resolves to the id of the saved note
   * @param id - known note id, null while the note is a draft
   */
  changed: (element: HTMLElement, saved: Promise<NoteId>, id: NoteId | null) => void;

  /** Cancel the pending cover of the note and drop the image of the running capture */
  clear: () => void;
}

/** Cover captures of one note, shared by every editor session that edits it */
interface NoteCovers {
  /** Id of the note, null while it is a draft */
  id: NoteId | null;
  /** Latest change waiting for its save, replaced by the next change of the note */
  pending: Change | null;
  /** Capture being rendered or uploaded, null when the note is idle */
  active: Capture | null;
  /** Capture waiting for the active one, replaced by the next one */
  waiting: Capture | null;
}

/** Change of the note content waiting for its save */
interface Change {
  covers: NoteCovers;
  publish: PublishCover;
  /** Live editor element */
  element: HTMLElement;
}

/** Cover capture of one saved change */
interface Capture {
  covers: NoteCovers;
  publish: PublishCover;
  /** Detached clone of the editor, taken once the save succeeded */
  element: HTMLElement;
  /** Id the save resolved to */
  id: NoteId;
  /** Whether a newer change or a clear dropped the capture, so its image is never published */
  stale: boolean;
}

/**
 * Cover captures of the notes that have any, by note id: registered when a note is edited and forgotten once it is idle, so that another editor session editing the same note finds the captures to drop and the upload to wait for
 */
const notes = new Map<NoteId, NoteCovers>();

function createCovers(): NoteCovers {
  return {
    id: null,
    pending: null,
    active: null,
    waiting: null,
  };
}

/** Resume in a macrotask, so the change handler returns before rendering starts */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function forget(covers: NoteCovers): void {
  if (covers.id !== null && notes.get(covers.id) === covers) {
    notes.delete(covers.id);
  }
}

/**
 * Make the captures of the note findable by its id, so that another editor session editing it joins them
 * @param covers - captures of the note
 */
function register(covers: NoteCovers): void {
  if (covers.id !== null) {
    notes.set(covers.id, covers);
  }
}

/**
 * Render and upload the capture unless a newer change or a clear dropped it; never fails, so that a cover error never reaches the content autosave
 * @param capture - handed-off capture
 */
async function render(capture: Capture): Promise<void> {
  try {
    await nextTask();

    if (!capture.stale) {
      const image = await renderElementScreenshot(capture.element, COVER_CONTAINER_STYLES);

      if (image !== null && !capture.stale) {
        await capture.publish(capture.id, image);
      }
    }
  } catch (error) {
    console.error(error);
  }
}

/**
 * Start the waiting capture once the note is idle, forget the note once nothing is left
 * @param covers - captures of the note to continue
 */
function advance(covers: NoteCovers): void {
  const { waiting } = covers;

  if (covers.active !== null) {
    return;
  }

  if (waiting === null) {
    if (covers.pending === null) {
      forget(covers);
    }

    return;
  }

  covers.waiting = null;
  covers.active = waiting;
  void render(waiting).finally(() => {
    covers.active = null;
    advance(covers);
  });
}

/**
 * Drop the pending change and the waiting capture of the note, make the running capture publish nothing
 * @param covers - captures of the note
 */
function invalidate(covers: NoteCovers): void {
  covers.pending = null;

  if (covers.active !== null) {
    covers.active.stale = true;
  }

  covers.waiting = null;
  advance(covers);
}

/**
 * Clone the editor and hand the capture over to rendering, unless a newer change replaced the change
 * @param change - change whose save succeeded
 * @param id - id the save resolved to
 */
function handOff(change: Change, id: NoteId): void {
  const { covers } = change;

  /** The draft learns the id of the note created from it, so the changes that follow with that id join its captures */
  covers.id ??= id;

  if (covers.pending !== change) {
    return;
  }

  covers.pending = null;
  covers.waiting = {
    covers,
    publish: change.publish,
    element: change.element.cloneNode(true) as HTMLElement,
    id,
    stale: false,
  };
  register(covers);
  advance(covers);
}

/**
 * Drop the change whose save failed, so its content is never captured
 * @param change - change whose save failed
 */
function discard(change: Change): void {
  const { covers } = change;

  if (covers.pending !== change) {
    return;
  }

  covers.pending = null;
  advance(covers);
}

/**
 * Scheduler of note cover refreshes
 *
 * Keeps cover generation out of the autosave: the editor is cloned once the matching save succeeds, then rendered and uploaded in the background. One capture runs at a time per note, only the newest change of a note is published, and covers of different notes do not wait for each other
 * @param updateCover - upload of the rendered cover
 * @returns scheduler state
 */
export function useNoteCover(updateCover: PublishCover): UseNoteCoverComposableState {
  /** Captures of the note currently edited in the page */
  let covers: NoteCovers = createCovers();

  function changed(element: HTMLElement, saved: Promise<NoteId>, id: NoteId | null): void {
    if (id !== null) {
      /** Join the captures of the note edited earlier in this page, so the stale ones are dropped and the upload is waited for */
      covers = notes.get(id) ?? (covers.id === id ? covers : createCovers());
      covers.id = id;
    } else if (covers.id !== null) {
      /** Another draft starts once the current note got its id */
      covers = createCovers();
    }

    invalidate(covers);

    const change: Change = {
      covers,
      publish: updateCover,
      element,
    };

    covers.pending = change;
    register(covers);

    void saved.then(savedId => handOff(change, savedId), () => discard(change));
  }

  function clear(): void {
    invalidate(covers);
  }

  return {
    changed,
    clear,
  };
}
