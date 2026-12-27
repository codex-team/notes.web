import { onBeforeUnmount, onMounted, ref, type Ref, type MaybeRefOrGetter, computed, toValue, watch } from 'vue';
import { noteService, editorToolsService } from '@/domain';
import type { Note, NoteContent, NoteId } from '@/domain/entities/Note';
import type { NoteTool } from '@/domain/entities/Note';
import { useRouter, useRoute } from 'vue-router';
import type { NoteDraft } from '@/domain/entities/NoteDraft';
import type EditorTool from '@/domain/entities/EditorTool';
import DomainError from '@/domain/entities/errors/Base';
import useNavbar from './useNavbar';
import { getTitle } from '@/infrastructure/utils/note';
import type { NoteHierarchy } from '@/domain/entities/NoteHierarchy';

/**
 * Creates base structure for the empty note:
 * First block is Header, second is an empty Paragraph
 */
function createDraft(): NoteDraft {
  return {
    content: {
      blocks: [
        {
          type: 'header',
          data: {
            level: 1,
            text: '',
          },
        },
        {
          type: 'paragraph',
          data: {
            text: '',
          },
        },
      ],
    },
  };
}

/**
 * Note hook state
 */
interface UseNoteComposableState {
  /**
   * NoteDraft - on new note creation
   * Note - when note is loaded
   * null - when note is not loaded yet
   */
  note: Ref<Note | NoteDraft | null>;

  /**
   * List of tools used in the note
   */
  noteTools: Ref<EditorTool[] | undefined>;

  /**
   * Creates/updates the note
   * @returns id of the created or updated note
   */
  save: (content: NoteContent, parentId: NoteId | undefined) => Promise<NoteId>;

  /**
   * Id that replaces the route of the current draft, null when no draft is being replaced
   *
   * Lets the page distinguish the draft receiving its own id from switching to another note
   */
  replacingDraftId: Ref<NoteId | null>;

  /**
   * Returns list of tools used in note
   */
  resolveToolsByContent: (content: NoteContent) => NoteTool[];

  /**
   * Load note by custom hostname
   */
  resolveHostname: () => Promise<void>;

  /**
   * Unlink note from parent
   */
  unlinkParent: () => Promise<void>;

  /**
   * Returns an array of note parents for the current note.
   */
  noteParents: Ref<Note[]>;

  /**
   * Defines if user can edit note
   */
  canEdit: Ref<boolean>;

  /**
   * Parent note, undefined if it's a root note
   */
  parentNote: Ref<Note | undefined>;

  /**
   * Title for bookmarks in the browser
   */
  noteTitle: Ref<string>;

  /**
   * Note hierarchy
   */
  noteHierarchy: Ref<NoteHierarchy | null>;
}

interface UseNoteComposableOptions {
  /**
   * Note identifier
   */
  id: MaybeRefOrGetter<NoteId | null>;

  /**
   * Identifier of the parent note of a new note, undefined for a root note
   *
   * Distinguishes new notes opened one after another in the same page
   */
  parentId?: MaybeRefOrGetter<NoteId | undefined>;
}

/**
 * Application service for working with the specific Note
 * @param options - note service options
 */
export default function (options: UseNoteComposableOptions): UseNoteComposableState {
  const { patchOpenedPageByUrl, deleteOpenedPageByUrl } = useNavbar();
  /**
   * Current note identifier
   */
  const currentId = computed(() => toValue(options.id));

  /**
   * Identifier of the parent note of the current new note
   */
  const currentParentId = computed(() => toValue(options.parentId));

  /**
   * Currently opened note
   *
   * When new note is created, fill with draft
   */
  const note = ref<Note | NoteDraft | null>(currentId.value === null ? createDraft() : null);

  /**
   * Here we will store the content of the note on last save
   */
  const lastUpdateContent = ref<NoteContent | null>(null);

  /**
   * List of tools used in the note
   * Undefined when note is not loaded yet
   * Empty array for drafts since they have no note tools
   */
  const noteTools = ref<EditorTool[] | undefined>(currentId.value === null ? [] : undefined);

  /**
   * Router instance used to replace the current route with note id
   */
  const router = useRouter();

  const route = useRoute();

  /**
   * Id that replaces the route of the current draft, null when no draft is being replaced
   */
  const replacingDraftId = ref<NoteId | null>(null);

  /**
   * Sequence number of the latest started save
   *
   * A completion of an older save or of a save started for a previously opened note must not update the state
   */
  let lastSaveSequence = 0;

  /**
   * Creation of a draft note that is in progress
   *
   * Fast edits of the same draft wait for the created note instead of creating duplicates
   */
  let pendingCreation: { parentId: NoteId | undefined; note: Promise<Note> } | null = null;

  /**
   * Whether the page using this composable was unmounted
   */
  let isUnmounted = false;

  onBeforeUnmount(() => {
    isUnmounted = true;
  });

  /**
   * Note Title identifier
   */
  const noteTitle = computed(() => {
    const noteContent = lastUpdateContent.value ?? note.value?.content;

    return getTitle(noteContent);
  });

  /**
   * Editing rights for the currently opened note
   *
   * true by default
   */
  const canEdit = ref<boolean>(true);

  /**
   * Parent note
   *
   * undefined by default
   */
  const parentNote = ref<Note | undefined>(undefined);

  /**
   * Note parents of the actual note
   *
   * Actual note by default
   */
  const noteParents = ref<Note[]>([]);
  /**
   * Note hierarchy
   *
   * null by default
   */
  const noteHierarchy = ref<NoteHierarchy | null>(null);

  /**
   * get note hierarchy
   * @param id - note id
   */
  async function getNoteHierarchy(id: NoteId): Promise<void> {
    let response = await noteService.getNoteHierarchy(id);

    noteHierarchy.value = response;
  }

  /**
   * Load note by id
   * @param id - Note identifier got from composable argument
   */
  async function load(id: NoteId): Promise<void> {
    try {
      /**
       * Load the note and its hierarchy in parallel so the sidebar position
       * is known before the page is rendered, preventing a layout flash
       */
      const [response] = await Promise.all([
        noteService.getNoteById(id),
        getNoteHierarchy(id).catch(() => {
          noteHierarchy.value = null;
        }),
      ]);

      note.value = response.note;
      canEdit.value = response.accessRights.canEdit;
      noteTools.value = response.tools;
      parentNote.value = response.parentNote;
      noteParents.value = response.parents;
    } catch (error) {
      deleteOpenedPageByUrl(route.path);
      if (error instanceof DomainError) {
        void router.push(`/error/${error.statusCode}`);
      } else {
        void router.push('/error/500');
      }
    }
  }

  /**
   * Returns list of tools used in the note
   * @param content - content of the note
   */
  function resolveToolsByContent(content: NoteContent): NoteTool[] {
    const uniqueNoteTools = new Map<string, NoteTool>();

    content.blocks.forEach((block) => {
      const toolClassAndInfo = editorToolsService.getToolByName(block.type);

      if (toolClassAndInfo === undefined) {
        return;
      }

      uniqueNoteTools.set(toolClassAndInfo.tool.id, {
        id: toolClassAndInfo.tool.id,
        name: toolClassAndInfo.tool.name,
      });
    });

    return Array.from(uniqueNoteTools.values());
  }

  /**
   * Replaces the draft route with the created note
   * @param id - Id of the created note
   */
  async function openCreatedNote(id: NoteId): Promise<void> {
    replacingDraftId.value = id;

    try {
      await router.replace({
        name: 'note',
        params: {
          id,
        },
      });
    } finally {
      replacingDraftId.value = null;
    }

    patchOpenedPageByUrl(
      route.path,
      {
        title: noteTitle.value,
        url: route.path,
      });

    /**
     * Get note Hierarchy when new Note is created
     */
    void getNoteHierarchy(id);
  }

  /**
   * Saves the note
   * @param content - Note content (Editor.js data)
   * @param parentId - Id of the parent note. If null, then it's a root note
   * @returns id of the created or updated note
   */
  async function save(content: NoteContent, parentId: NoteId | undefined): Promise<NoteId> {
    if (note.value === null) {
      throw new Error('Note is not loaded yet');
    }

    const sequence = ++lastSaveSequence;
    const id = currentId.value;

    /**
     * Resolve tools that are used in note
     */
    const specifiedNoteTools = resolveToolsByContent(content);

    let savedId: NoteId;

    if (id !== null) {
      await noteService.updateNoteContentAndTools(id, content, specifiedNoteTools);

      savedId = id;
    } else if (pendingCreation !== null && pendingCreation.parentId === parentId) {
      /**
       * The draft is being created by a previous save, so save the content as an update of the created note
       */
      const created = await pendingCreation.note;

      await noteService.updateNoteContentAndTools(created.id, content, specifiedNoteTools);

      savedId = created.id;
    } else {
      /**
       * @todo try-catch domain errors
       */
      const creation = noteService.createNote(content, specifiedNoteTools, parentId);

      pendingCreation = {
        parentId,
        note: creation,
      };

      try {
        const created = await creation;

        savedId = created.id;

        /**
         * The user could have left the draft while it was being created
         */
        if (!isUnmounted && pendingCreation?.note === creation) {
          await openCreatedNote(created.id);
        }
      } finally {
        if (pendingCreation?.note === creation) {
          pendingCreation = null;
        }
      }
    }

    /**
     * Store just saved content in memory
     */
    if (sequence === lastSaveSequence && !isUnmounted) {
      lastUpdateContent.value = content;
    }

    return savedId;
  }

  /**
   * Unlink note from parent
   */
  async function unlinkParent(): Promise<void> {
    if (note.value === null) {
      throw new Error('Note is not loaded yet');
    }

    if (currentId.value === null) {
      throw new Error('Note id is not defined');
    }

    await noteService.unlinkParent(currentId.value);

    parentNote.value = undefined;
  }

  /**
   * Get note by custom hostname
   */
  const resolveHostname = async (): Promise<void> => {
    note.value = (await noteService.getNoteByHostname(location.hostname)).note;
  };

  onMounted(() => {
    /**
     * If we have id, load note and note hierarchy
     */
    if (currentId.value !== null) {
      void load(currentId.value);
    }
  });

  /**
   * Reset note to the initial state
   */
  function resetNote(): void {
    note.value = createDraft();
    noteTools.value = [];
    canEdit.value = true;
    lastUpdateContent.value = null;
    noteHierarchy.value = null;
  }

  /**
   * Recursively update the note hierarchy title
   * @param hierarchy - The note hierarchy to update
   * @param title - The new title to update in the hierarchy
   */
  function updateNoteHierarchyContent(hierarchy: NoteHierarchy | null, title: string): void {
    // If hierarchy is null, there's nothing to update
    if (!hierarchy) {
      return;
    }

    // If content is null, we can't update the hierarchy content
    if (!title) {
      return;
    }

    // Update the title of the current note in the hierarchy if it matches the currentId
    if (hierarchy.noteId === currentId.value) {
      hierarchy.noteTitle = title;
    }

    // Recursively update child notes
    if (hierarchy.childNotes) {
      hierarchy.childNotes.forEach(child => updateNoteHierarchyContent(child, title));
    }
  }

  watch([currentId, currentParentId], ([newId]) => {
    /**
     * The draft receives the id of the note just created from it: there is nothing to load or to reset
     */
    if (newId !== null && newId === replacingDraftId.value) {
      return;
    }

    /**
     * Saves and creations of the previously opened note are not relevant anymore
     */
    lastSaveSequence++;
    pendingCreation = null;

    /**
     * One note is open, user clicks on "+" to create another new note
     * Clear existing note
     */
    if (newId === null) {
      resetNote();

      return;
    }

    void load(newId);
  });

  watch(noteTitle, (currentNoteTitle) => {
    if (route.name == 'note') {
      patchOpenedPageByUrl(
        route.path,
        {
          title: currentNoteTitle,
          url: route.path,
        });
    }
    updateNoteHierarchyContent(noteHierarchy.value, currentNoteTitle);
  });

  return {
    note,
    noteTools,
    noteTitle,
    canEdit,
    resolveHostname,
    resolveToolsByContent,
    save,
    unlinkParent,
    noteParents,
    parentNote,
    noteHierarchy,
    replacingDraftId,
  };
}
