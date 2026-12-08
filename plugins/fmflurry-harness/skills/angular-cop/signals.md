# angular-cop / signals + change detection

Angular signals, computed, effects, OnPush. Applies to `*.component.ts`, `*.component.html`, `*.directive.ts`.

## 🔴 Important

### Method calls in templates
```html
<!-- BAD -->
<div>{{ getDisplayName() }}</div>
<div *ngFor="let item of buildItems()">...</div>

<!-- GOOD -->
<div>{{ displayName() }}</div>           <!-- computed signal -->
<div *ngFor="let item of items()">...</div>
```
Why: change detection re-invokes every CD cycle. Burns CPU. Breaks OnPush guarantees.
Fix: convert to `computed(() => ...)`. Helper stays as private method on the class for use in the computed body.

### `effect()` writing to signals without `allowSignalWrites`
```ts
// BAD - silent throw
effect(() => this.count.set(this.count() + 1));

// GOOD - explicit opt-in
effect(() => this.count.set(this.count() + 1), { allowSignalWrites: true });
```
But: writing in effects is a smell. Prefer `computed` derivation.

### Signal mutation inside computed
```ts
// BAD - computed must be pure
readonly total = computed(() => {
  this.cache.set('x');  // 🔴 side effect
  return this.items().length;
});
```

### Inline component template
```ts
// BAD - template property inline
@Component({
  selector: 'app-foo',
  template: `<div>{{ message }}</div>`,
  styleUrls: ['./foo.component.scss'],
})
export class FooComponent {}

// GOOD - templateUrl external
@Component({
  selector: 'app-foo',
  templateUrl: './foo.component.html',
  styleUrls: ['./foo.component.scss'],
})
export class FooComponent {}
```
Why: external templates preserve HTML tooling, enable IDE refactoring, reduce class file size, and keep diffs clean.

### Zoneless / OnPush: template reads state that is not a signal
Applies when the app is zoneless (`provideZonelessChangeDetection()`, no `zone.js` in `polyfills`) or the component is OnPush. Without Zone.js nothing re-renders the view after an async callback: a view is refreshed only when a signal it read changes, an input changes, one of its template listeners fires, or `markForCheck()` runs. A template expression that reads plain state shows a stale value, with no error.

Flag a template binding (`{{ }}`, `[prop]`, `@if`, `@for`, `[disabled]`) of a zoneless or OnPush component that reads:
- reactive-form state: `form.invalid`, `form.valid`, `form.pending`, `ctrl.touched`, `ctrl.dirty`, `ctrl.errors`, `ctrl.hasError(...)`, `ctrl.value`, on a `FormControl`, `FormGroup` or `FormArray`. These are plain getters; Angular does not track them.
- a plain class field assigned in `subscribe`, `setTimeout`, `setInterval`, a promise `then`, or an `effect()`, instead of a `signal` set there.
- an `Observable` without the `async` pipe or `toSignal()`.

```ts
// BAD - stale under zoneless: a markAsTouched() from the submit handler of another component, or a
// setValue() from an HTTP callback, changes form state without re-rendering this view.
// <button [disabled]="form.invalid">
// @if (form.controls.name.touched && form.controls.name.hasError('required')) { <p>…</p> }

// ALSO BAD - computed keyed on control.events. setValue(v, { emitEvent: false }) and
// updateValueAndValidity({ emitEvent: false }) send no event, so the cached value goes stale.
readonly invalid = toSignal(this.form.events.pipe(map(() => this.form.invalid)));

// GOOD - a signal of the form that notifies on every form event; the template reads the state live.
private readonly formRef = signal(this.form, { equal: () => false });
constructor() {
  this.form.events.pipe(takeUntilDestroyed()).subscribe(() => this.formRef.set(this.form));
}
// template: @let f = formRef();  <button [disabled]="f.invalid">
```
Reading `f.invalid` live means every re-render, whatever triggered it, shows the current state, including a change made with `emitEvent: false`. A plain field set in an async callback becomes a `signal` set there. An `Observable` goes through `async` or `toSignal()`.
Why: the view shows a wrong state (a Save button still disabled on a valid form, an error that never shows) and no test with Zone.js catches it. Tag 🔴 Important [bug] when the component is zoneless or OnPush; ❓ when you cannot tell.

## 🟡 Nit [risk]

### Missing OnPush
Standalone components default to `Default` CD. With signals you almost always want OnPush:
```ts
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  // ...
})
```

### `input()` / `output()` not used in new code
New Angular (16+) components should prefer signal inputs:
```ts
// PREFER
readonly userId = input.required<string>();
readonly save = output<User>();

// LEGACY (flag if added in this PR)
@Input() userId!: string;
@Output() save = new EventEmitter<User>();
```

### Untracked reads where reactivity is intended
```ts
// BAD - won't react
const value = untracked(() => this.signal());
return computed(() => value);

// GOOD
return computed(() => this.signal());
```

## 🟡 Nit

- Signal name should not end in `$` (that's RxJS convention).
- `Signal<T>` over `WritableSignal<T>` in public APIs (read-only exposure).
- `as const` on signal default arrays/objects to keep identity stable.

## Helpers vs. standalone functions

Convention: pure helpers used by computed signals stay as **private methods on the class**, not standalone module functions. Use functional style (pure, no side effects) inside the class.

```ts
class FooComponent {
  readonly items = input.required<Item[]>();
  readonly filter = signal('');

  // private method, pure
  private matches(item: Item, q: string): boolean {
    return item.name.toLowerCase().includes(q.toLowerCase());
  }

  readonly visible = computed(() => this.items().filter(i => this.matches(i, this.filter())));
}
```

## Reporting

Cite the template line for `{{ method() }}` findings. Cite the class line for `computed` / `effect` findings. If both template + class are in the diff, prefer the template citation (closer to user impact).
