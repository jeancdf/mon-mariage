import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../auth/auth.service';
import {
  IDEA_CATEGORIES, Idea, IdeaCategory, IdeaInput, IdeasApiService, MAX_IDEA_COLORS, MAX_IDEA_PHOTOS,
} from '../../data/ideas-api.service';
import { apiError } from '../../shared/api-error';
import { AutofocusDirective } from '../../shared/autofocus.directive';
import { ConfirmDialogComponent } from '../../shared/confirm-dialog.component';
import { IconComponent } from '../../shared/icon.component';
import { ToastService } from '../../shared/toast.service';
import { shrinkPhoto } from '../civil/shrink-photo';

type Filter = 'all' | Exclude<IdeaCategory, 'univers'>;
/** A photo picked for an idea that is not saved yet: sent right after the idea is created. */
interface PendingPhoto { key: number; data: string }

const emptyForm = (category: IdeaCategory = 'accueil'): IdeaInput => ({ category, title: '', note: '', link: '', colors: [] });
const LABELS = new Map(IDEA_CATEGORIES.map(category => [category.value, category.label]));

@Component({
  selector: 'app-ideas',
  standalone: true,
  imports: [FormsModule, IconComponent, ConfirmDialogComponent, AutofocusDirective],
  templateUrl: './ideas.component.html',
  host: { '(document:keydown)': 'onKeydown($event)' },
})
export class IdeasComponent {
  private readonly api = inject(IdeasApiService);
  private readonly toast = inject(ToastService);
  readonly auth = inject(AuthService);

  readonly ideas = signal<Idea[]>([]);
  readonly loading = signal(true);
  readonly loadError = signal('');
  readonly saving = signal(false);
  readonly uploading = signal(false);
  readonly filter = signal<Filter>('all');
  /** The idea being edited (id null: a new one). */
  readonly editor = signal<{ id: string | null } | null>(null);
  readonly viewer = signal<{ ideaId: string; index: number } | null>(null);
  readonly dragOver = signal(false);
  readonly categories = IDEA_CATEGORIES;
  readonly maxPhotos = MAX_IDEA_PHOTOS;
  readonly maxColors = MAX_IDEA_COLORS;

  form: IdeaInput = emptyForm();
  pending: PendingPhoto[] = [];
  ideaPendingDeletion: Idea | null = null;
  private pendingKey = 0;
  /** Re-encodes a picture for upload; replaced in unit tests, which have no canvas. */
  shrink: (file: Blob) => Promise<string> = shrinkPhoto;

  canEdit(): boolean { return this.auth.can('ideas', 'edit'); }
  readonly univers = computed(() => this.ideas().filter(idea => idea.category === 'univers'));
  readonly chips = computed(() => {
    const board = this.ideas().filter(idea => idea.category !== 'univers');
    return [
      { value: 'all' as Filter, label: 'Toutes', count: board.length },
      ...IDEA_CATEGORIES.filter(category => category.value !== 'univers').map(category => ({
        value: category.value as Filter, label: category.label, count: board.filter(idea => idea.category === category.value).length,
      })),
    ];
  });
  readonly board = computed(() => {
    const filter = this.filter();
    return this.ideas().filter(idea => idea.category !== 'univers' && (filter === 'all' || idea.category === filter));
  });
  readonly edited = computed(() => {
    const id = this.editor()?.id;
    return id ? this.ideas().find(idea => idea.id === id) ?? null : null;
  });
  readonly viewed = computed(() => {
    const view = this.viewer();
    const idea = view ? this.ideas().find(item => item.id === view.ideaId) : undefined;
    const photo = idea?.photos[view!.index];
    return idea && photo ? { idea, photo, index: view!.index } : null;
  });

  constructor() { void this.reload(); }

  async reload(): Promise<void> {
    this.loading.set(true);
    this.loadError.set('');
    try {
      this.ideas.set(await this.api.load());
    } catch (error) {
      this.loadError.set(apiError(error, 'Impossible de charger les idées.'));
    } finally { this.loading.set(false); }
  }

  label(category: IdeaCategory): string {
    return LABELS.get(category) ?? category;
  }

  /** Photos already saved (editing) plus those waiting for the new idea. */
  photoCount(): number {
    return (this.edited()?.photos.length ?? 0) + this.pending.length;
  }

  pendingUrl(photo: PendingPhoto): string {
    return `data:image/jpeg;base64,${photo.data}`;
  }

  // ── Editor ────────────────────────────────────────────────────────
  openNew(category?: IdeaCategory): void {
    const filter = this.filter();
    this.form = emptyForm(category ?? (filter === 'all' ? 'accueil' : filter));
    this.pending = [];
    this.editor.set({ id: null });
  }

  openEdit(idea: Idea): void {
    const { id: _id, photos: _photos, ...values } = idea;
    this.form = { ...values, colors: [...values.colors] };
    this.pending = [];
    this.editor.set({ id: idea.id });
  }

  closeEditor(): void {
    if (this.saving() || this.uploading()) return;
    this.editor.set(null);
    this.pending = [];
  }

  addColor(): void {
    if (this.form.colors.length < MAX_IDEA_COLORS) this.form.colors = [...this.form.colors, '#e9b444'];
  }

  removeColor(index: number): void {
    this.form.colors = this.form.colors.filter((_, position) => position !== index);
  }

  async save(): Promise<void> {
    const editor = this.editor();
    if (!editor || this.uploading() || !this.form.title.trim()) return;
    const idea: IdeaInput = {
      ...this.form,
      title: this.form.title.trim(),
      link: this.form.link.trim(),
      // Colors only mean something in the Univers band.
      colors: this.form.category === 'univers' ? this.form.colors : [],
    };
    if (editor.id) {
      if (await this.write(() => this.api.update(editor.id!, idea), 'Impossible d’enregistrer l’idée.', 'Idée enregistrée.')) this.editor.set(null);
      return;
    }
    const before = new Set(this.ideas().map(item => item.id));
    if (!(await this.write(() => this.api.create(idea), 'Impossible d’ajouter l’idée.'))) return;
    const created = this.ideas().find(item => !before.has(item.id));
    const pending = this.pending;
    this.pending = [];
    this.editor.set(null);
    if (created && pending.length) await this.upload(created.id, pending.map(photo => photo.data));
    this.toast.success('Idée ajoutée.');
  }

  async confirmDelete(): Promise<void> {
    const idea = this.ideaPendingDeletion;
    this.ideaPendingDeletion = null;
    if (!idea || this.uploading()) return;
    if (await this.write(() => this.api.remove(idea.id), 'Impossible de supprimer l’idée.', 'Idée supprimée.')) {
      if (this.editor()?.id === idea.id) this.editor.set(null);
      if (this.viewer()?.ideaId === idea.id) this.viewer.set(null);
    }
  }

  // ── Photos ────────────────────────────────────────────────────────
  onFileInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = '';
    void this.addFiles(files);
  }

  onDragOver(event: DragEvent): void {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.dragOver.set(true);
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragOver.set(false);
    void this.addFiles([...(event.dataTransfer?.files ?? [])]);
  }

  /** Ctrl+V of a copied image anywhere in the editor. */
  onPaste(event: ClipboardEvent): void {
    const files = [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'));
    if (!files.length) return;
    event.preventDefault();
    void this.addFiles(files);
  }

  /** Shrinks each picture in the browser; saved at once for an existing idea, kept for a new one. */
  async addFiles(chosen: File[]): Promise<void> {
    const editor = this.editor();
    if (!editor || !this.canEdit() || this.uploading() || this.saving()) return;
    const images = chosen.filter(file => file.type.startsWith('image/'));
    const files = images.slice(0, Math.max(0, MAX_IDEA_PHOTOS - this.photoCount()));
    if (images.length > files.length) this.toast.error(`${MAX_IDEA_PHOTOS} photos au maximum par idée.`);
    if (!files.length) return;
    this.uploading.set(true);
    const encoded: string[] = [];
    try {
      for (const file of files) {
        try { encoded.push(await this.shrink(file)); } catch (error) {
          this.toast.error(error instanceof Error && error.message.includes('Photo trop lourde')
            ? error.message
            : `« ${file.name} » n’est pas une image lisible.`);
        }
      }
    } finally { this.uploading.set(false); }
    if (!encoded.length) return;
    if (editor.id) await this.upload(editor.id, encoded, true);
    else this.pending = [...this.pending, ...encoded.map(data => ({ key: ++this.pendingKey, data }))];
  }

  removePending(key: number): void {
    this.pending = this.pending.filter(photo => photo.key !== key);
  }

  async removePhoto(idea: Idea, photoId: string): Promise<void> {
    if (this.uploading()) return;
    await this.write(() => this.api.removePhoto(idea.id, photoId), 'Impossible de retirer la photo.', 'Photo retirée.');
  }

  private async upload(ideaId: string, photos: string[], announce = false): Promise<void> {
    this.uploading.set(true);
    let added = 0;
    try {
      for (const data of photos) {
        if (!(await this.write(() => this.api.addPhoto(ideaId, data), 'Impossible d’ajouter la photo.'))) break;
        added += 1;
      }
    } finally { this.uploading.set(false); }
    if (announce && added) this.toast.success(added > 1 ? `${added} photos ajoutées.` : 'Photo ajoutée.');
  }

  openPhotos(idea: Idea, index = 0): void {
    this.viewer.set({ ideaId: idea.id, index });
  }

  stepPhoto(delta: number): void {
    const view = this.viewed();
    if (!view) return;
    const count = view.idea.photos.length;
    this.viewer.set({ ideaId: view.idea.id, index: (view.index + delta + count) % count });
  }

  onKeydown(event: KeyboardEvent): void {
    if (this.viewer()) {
      if (event.key === 'Escape') this.viewer.set(null);
      else if (event.key === 'ArrowLeft') this.stepPhoto(-1);
      else if (event.key === 'ArrowRight') this.stepPhoto(1);
    } else if (event.key === 'Escape' && this.editor() && !this.ideaPendingDeletion) {
      this.closeEditor();
    }
  }

  private async write(work: () => Promise<Idea[]>, fallback: string, success?: string): Promise<boolean> {
    if (!this.canEdit() || this.saving()) return false;
    this.saving.set(true);
    try {
      this.ideas.set(await work());
      if (success) this.toast.success(success);
      return true;
    } catch (error) {
      this.toast.error(apiError(error, fallback));
      return false;
    } finally { this.saving.set(false); }
  }
}
