import './styles.css';
import { createRenderer } from './core/Renderer';
import { Game } from './game/Game';

const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas');
if (!canvas) throw new Error('Missing #game-canvas element.');

// One shared WebGLRenderer across Game <-> Hero Studio prevents GL context/texture
// listener leaks and ensures clean WebGL state resets on mode switches.
const sharedRenderer = createRenderer(canvas);
let activeDispose: (() => void) | null = null;
let mountToken = 0;

function mountHeroShowcase(): void {
  const token = ++mountToken;
  activeDispose?.();
  activeDispose = null;
  sharedRenderer.state.reset();
  const uiRoot = document.querySelector<HTMLElement>('#ui-root');
  const touch = document.querySelector<HTMLElement>('#touch-controls');
  if (uiRoot) uiRoot.style.display = 'none';
  if (touch) touch.style.display = 'none';

  void import('./character/HeroShowcase')
    .then(({ HeroShowcase }) => {
      if (token !== mountToken) return;
      sharedRenderer.state.reset();
      const showcase = new HeroShowcase(canvas!, sharedRenderer, () => {
        mountGame();
      });
      showcase.start();
      activeDispose = () => showcase.dispose();
    })
    .catch((err) => {
      console.error('Failed to load Hero Studio:', err);
      if (token === mountToken) mountGame();
    });
}

function mountGame(): void {
  mountToken += 1;
  activeDispose?.();
  activeDispose = null;
  sharedRenderer.state.reset();
  const uiRoot = document.querySelector<HTMLElement>('#ui-root');
  const touch = document.querySelector<HTMLElement>('#touch-controls');
  if (uiRoot) uiRoot.style.display = '';
  if (touch) touch.style.display = '';

  const game = new Game(canvas!, {
    renderer: sharedRenderer,
    onOpenHeroShowcase: () => mountHeroShowcase(),
  });
  game.start();
  activeDispose = () => game.dispose();
}

const params = new URLSearchParams(window.location.search);
if (params.get('showcase') === 'hero') {
  mountHeroShowcase();
} else {
  mountGame();
}

window.addEventListener(
  'beforeunload',
  () => {
    mountToken += 1;
    activeDispose?.();
    activeDispose = null;
    sharedRenderer.dispose();
  },
  { once: true },
);
