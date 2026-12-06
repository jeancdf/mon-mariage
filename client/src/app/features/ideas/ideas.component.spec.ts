import { TestBed } from '@angular/core/testing';
import { IdeasComponent } from './ideas.component';
import { Idea, IdeasApiService } from '../../data/ideas-api.service';
import { AuthService } from '../../auth/auth.service';
import { ToastService } from '../../shared/toast.service';

const idea = (id: string, category: Idea['category'], title: string, extra: Partial<Idea> = {}): Idea =>
  ({ id, category, title, note: '', link: '', colors: [], photos: [], ...extra });

describe('Ideas page', () => {
  const ideas: Idea[] = [
    idea('u1', 'univers', 'Tournesol'),
    idea('i1', 'accueil', 'Panneaux', { photos: [{ id: 'p1', url: '/api/ideas/photos/p1' }] }),
    idea('i2', 'soiree', 'Lancer de bouquet'),
    idea('i3', 'soiree', 'Discours'),
  ];
  let component: IdeasComponent;
  let api: Record<string, ReturnType<typeof vi.fn>>;
  let can: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    api = {
      load: vi.fn(async () => structuredClone(ideas)),
      create: vi.fn(async (input: Idea) => [...structuredClone(ideas), { ...input, id: 'new', photos: [] }]),
      update: vi.fn(async () => structuredClone(ideas)),
      addPhoto: vi.fn(async () => structuredClone(ideas)),
      removePhoto: vi.fn(async () => structuredClone(ideas)),
      remove: vi.fn(async () => structuredClone(ideas)),
    };
    can = vi.fn(() => true);
    TestBed.configureTestingModule({ providers: [
      { provide: IdeasApiService, useValue: api },
      { provide: AuthService, useValue: { can } },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
    ] });
    component = TestBed.runInInjectionContext(() => new IdeasComponent());
    component.shrink = async file => `encoded-${(file as File).name}`;
    await Promise.resolve();
    await Promise.resolve();
  });

  it('keeps Univers ideas in their band and filters the board by theme', () => {
    expect(component.univers().map(item => item.title)).toEqual(['Tournesol']);
    expect(component.board().map(item => item.id)).toEqual(['i1', 'i2', 'i3']);
    expect(component.chips().map(chip => chip.count)).toEqual([3, 1, 2, 0, 0]);
    component.filter.set('soiree');
    expect(component.board().map(item => item.id)).toEqual(['i2', 'i3']);
  });

  it('opens a new idea on the filtered theme and drops colors outside Univers', async () => {
    component.filter.set('cadeaux');
    component.openNew();
    expect(component.form.category).toBe('cadeaux');
    component.form = { ...component.form, title: '  Ex-libris ', colors: ['#ffffff'] };
    await component.save();
    expect(api['create']).toHaveBeenCalledWith({ category: 'cadeaux', title: 'Ex-libris', note: '', link: '', colors: [] });
    expect(component.editor()).toBeNull();
  });

  it('sends the photos picked for a new idea once it is created', async () => {
    component.openNew();
    await component.addFiles([new File(['a'], 'a.jpg', { type: 'image/jpeg' }), new File(['x'], 'notes.txt', { type: 'text/plain' })]);
    expect(component.pending.map(photo => photo.data)).toEqual(['encoded-a.jpg']);
    expect(api['addPhoto']).not.toHaveBeenCalled();
    component.form.title = 'Arche';
    await component.save();
    expect(api['addPhoto']).toHaveBeenCalledWith('new', 'encoded-a.jpg');
    expect(component.pending).toEqual([]);
  });

  it('saves photos at once when editing, and changes nothing without the edit right', async () => {
    component.openEdit(ideas[1]);
    await component.addFiles([new File(['b'], 'b.png', { type: 'image/png' })]);
    expect(api['addPhoto']).toHaveBeenCalledWith('i1', 'encoded-b.png');

    can.mockReturnValue(false);
    await component.removePhoto(ideas[1], 'p1');
    await component.save();
    expect(api['removePhoto']).not.toHaveBeenCalled();
    expect(api['update']).not.toHaveBeenCalled();
  });
});
