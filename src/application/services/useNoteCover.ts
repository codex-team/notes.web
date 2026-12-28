import type { NoteId } from '@/domain/entities/Note';
import { renderElementScreenshot } from '@/infrastructure/utils/screenshot';

/** Quiet period after the last edit before taking its cover snapshot */
const CAPTURE_DELAY_MS = 2000;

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

type PublishCover = (id: NoteId, data: Blob) => Promise<void>;

interface UseNoteCoverComposableState {
  /** Register a live editor change and the save it must wait for */
  changed: (element: HTMLElement, saved: Promise<NoteId>) => void;
  /** Drop the current note's unfinished captures */
  clear: () => void;
  /** Start a new editor session, even if both notes are drafts */
  open: (id: NoteId | null) => void;
  /** Bind the current draft to its own created id without starting a new session */
  identify: (id: NoteId) => void;
  /** Snapshot the outgoing editor before it is removed */
  close: () => void;
}

/** Save state stays separate from the element so dropping a capture releases its DOM even while the save is pending */
interface CoverJob {
  publish: PublishCover;
  savedId: NoteId | null;
  stale: boolean;
}

interface Capture {
  job: CoverJob;
  element: HTMLElement;
}

interface PendingCapture extends Capture {
  session: NoteCovers;
  timer: ReturnType<typeof setTimeout> | null;
}

/** Shared work of one note, with one active job and at most one newer edit */
interface NoteCovers {
  id: NoteId | null;
  pending: PendingCapture | null;
  active: CoverJob | null;
  waiting: Capture | null;
}

/** Known notes with unfinished work, shared across editor sessions */
const notes = new Map<NoteId, NoteCovers>();

function createCovers(id: NoteId | null): NoteCovers {
  return {
    id,
    pending: null,
    active: null,
    waiting: null,
  };
}

/** Yield before rendering so it never blocks the change or navigation handler */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function render({ job, element }: Capture, id: NoteId): Promise<void> {
  try {
    await nextTask();

    if (!job.stale) {
      const image = await renderElementScreenshot(element, COVER_CONTAINER_STYLES);

      if (image !== null && !job.stale) {
        await job.publish(id, image);
      }
    }
  } catch (error) {
    console.error(error);
  }
}

function takePending(covers: NoteCovers): PendingCapture | null {
  const { pending } = covers;

  covers.pending = null;

  if (pending?.timer != null) {
    clearTimeout(pending.timer);
  }

  return pending;
}

/**
 * Detach the latest edit from the live editor without waiting for its save
 * @param covers - Work of the note being captured
 */
function snapshot(covers: NoteCovers): void {
  const pending = takePending(covers);

  if (pending !== null) {
    covers.waiting = {
      job: pending.job,
      element: pending.element.cloneNode(true) as HTMLElement,
    };
  }
}

/**
 * Start the next ready capture and remove idle notes from the registry
 * @param covers - Work of the note to continue
 */
function advance(covers: NoteCovers): void {
  if (covers.pending?.timer === null && covers.pending.job.savedId !== null) {
    snapshot(covers);
  }

  const { id, pending, active, waiting } = covers;

  if (pending === null && active === null && waiting === null) {
    if (id !== null && notes.get(id) === covers) {
      notes.delete(id);
    }

    return;
  }

  if (id !== null) {
    notes.set(id, covers);
  }

  if (active !== null || waiting === null || waiting.job.savedId === null) {
    return;
  }

  covers.waiting = null;
  covers.active = waiting.job;
  void render(waiting, waiting.job.savedId).finally(() => {
    covers.active = null;
    advance(covers);
  });
}

function invalidate(covers: NoteCovers): void {
  takePending(covers);
  covers.waiting = null;

  if (covers.active !== null) {
    covers.active.stale = true;
  }

  advance(covers);
}

/**
 * Bind a draft without replacing work registered by a session that already opened the created note
 * @param covers - Work of the draft to bind
 * @param id - Id of the created note
 */
function assignId(covers: NoteCovers, id: NoteId): boolean {
  if (covers.id !== null) {
    return covers.id === id;
  }

  const existing = notes.get(id);

  covers.id = id;

  if (existing !== undefined) {
    invalidate(covers);

    return false;
  }

  return true;
}

function discard(covers: NoteCovers, job: CoverJob): void {
  if (covers.pending?.job === job) {
    takePending(covers);
  } else if (covers.waiting?.job === job) {
    covers.waiting = null;
  } else {
    return;
  }

  advance(covers);
}

/**
 * Capture a note's latest saved edit after typing pauses and serialize its cover writes independently of autosave.
 * @param updateCover - Upload of the rendered cover
 * @param id - Id of the initially opened note, null for a draft
 */
export function useNoteCover(updateCover: PublishCover, id: NoteId | null): UseNoteCoverComposableState {
  let session = createCovers(id);

  /** A note can accrue background work after this session opens, so look it up at the point of use */
  function current(): NoteCovers {
    return session.id === null ? session : notes.get(session.id) ?? session;
  }

  function changed(element: HTMLElement, saved: Promise<NoteId>): void {
    const covers = current();

    invalidate(covers);

    const job: CoverJob = {
      publish: updateCover,
      savedId: null,
      stale: false,
    };

    const pending: PendingCapture = {
      job,
      element,
      session,
      timer: null,
    };

    covers.pending = pending;
    pending.timer = setTimeout(() => {
      pending.timer = null;
      advance(covers);
    }, CAPTURE_DELAY_MS);
    advance(covers);

    void saved.then((savedId) => {
      if (covers.pending?.job !== job && covers.waiting?.job !== job) {
        return;
      }

      if (!assignId(covers, savedId)) {
        discard(covers, job);

        return;
      }

      job.savedId = savedId;
      advance(covers);
    }, () => discard(covers, job));
  }

  function clear(): void {
    invalidate(current());
  }

  function close(): void {
    const covers = current();

    if (covers.pending?.session === session) {
      snapshot(covers);
      advance(covers);
    }
  }

  function open(nextId: NoteId | null): void {
    close();
    session = createCovers(nextId);
  }

  function identify(createdId: NoteId): void {
    if (assignId(session, createdId)) {
      advance(session);
    }
  }

  return {
    changed,
    clear,
    open,
    identify,
    close,
  };
}
