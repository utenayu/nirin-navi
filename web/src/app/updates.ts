// アプリの新しい版の知らせと切り替え（無線アプリ pwa/dist/updates.js と同じ作り）。
// 新しいサービスワーカーは「待ち」で止まり、利用者が「更新する」を押したときだけ切り替えて開き直す。
// 別の窓が先に切り替えても、この窓は勝手に開き直さない（走行中の案内を止めない）。

export interface UpdateDeps {
  serviceWorker: ServiceWorkerContainer;
  reload?: () => void;
  timeout?: number;
}

export class AppUpdate extends EventTarget {
  available = false;
  applying = false;
  dismissed = false;
  error = '';
  private readonly sw: ServiceWorkerContainer;
  private readonly reload: () => void;
  private readonly timeout: number;
  private controller: ServiceWorker | null;
  private registration: ServiceWorkerRegistration | null = null;
  private waiting: ServiceWorker | null = null;
  private activatedElsewhere = false;
  private finishActivation: (() => void) | null = null;

  constructor({ serviceWorker, reload = () => location.reload(), timeout = 12000 }: UpdateDeps) {
    super();
    this.sw = serviceWorker;
    this.reload = reload;
    this.timeout = timeout;
    this.controller = serviceWorker.controller;
    serviceWorker.addEventListener('controllerchange', () => {
      const previous = this.controller;
      this.controller = serviceWorker.controller;
      if (previous && previous !== this.controller) {
        this.activatedElsewhere = true;
        this.available = true;
        this.dismissed = false;
        this.finishActivation?.();
        this.emit();
      }
    });
  }

  private emit(): void {
    this.dispatchEvent(new Event('state'));
  }

  bind(registration: ServiceWorkerRegistration): void {
    this.registration = registration;
    const watch = () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed') setTimeout(() => this.refresh(), 0);
      });
    };
    registration.addEventListener('updatefound', watch);
    watch();
    this.refresh();
  }

  /** 待っている新しい版があれば知らせる。初めて入れたとき（前の版が無い）は知らせない。 */
  refresh(): void {
    if (!this.registration?.waiting || !this.sw.controller) return;
    if (this.waiting !== this.registration.waiting) {
      this.waiting = this.registration.waiting;
      this.dismissed = false;
    }
    this.available = true;
    this.emit();
  }

  /** 公開先に新しい版が無いか確かめる。見つかれば true（入れ終わると available になる）。 */
  async check(): Promise<'found' | 'latest' | 'error'> {
    if (!this.registration) return 'error';
    try {
      await this.registration.update();
      if (this.registration.installing || this.registration.waiting) {
        this.refresh();
        return 'found';
      }
      return 'latest';
    } catch {
      return 'error';
    }
  }

  dismiss(): void {
    this.dismissed = true;
    this.emit();
  }

  private async activate(worker: ServiceWorker): Promise<void> {
    if (this.sw.controller === worker) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        this.finishActivation = resolve;
        timer = setTimeout(
          () => reject(new Error('更新が終わりませんでした。もう一度「更新する」を押してください。')),
          this.timeout,
        );
        worker.postMessage({ type: 'ACTIVATE_UPDATE' });
      });
    } finally {
      clearTimeout(timer);
      this.finishActivation = null;
    }
  }

  async apply(): Promise<boolean> {
    if (!this.available || this.applying) return false;
    this.applying = true;
    this.error = '';
    this.emit();
    try {
      const worker = this.registration?.waiting;
      if (worker) await this.activate(worker);
      else if (!this.activatedElsewhere) throw new Error('新しい版を確かめられません。少し待ってからもう一度お試しください。');
      this.reload();
      return true;
    } catch (e) {
      this.applying = false;
      this.error = e instanceof Error ? e.message : String(e);
      this.emit();
      return false;
    }
  }
}

export const updater: AppUpdate | null =
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.isSecureContext
    ? new AppUpdate({ serviceWorker: navigator.serviceWorker })
    : null;

/** サービスワーカーを入れ、新しい版を見張る（開いた時・画面に戻った時・1 時間ごとに確かめる）。 */
export function registerServiceWorker(): void {
  if (!updater || import.meta.env.DEV) return;
  navigator.serviceWorker
    .register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      updater.bind(reg);
      const check = () => void updater.check();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
      window.setInterval(check, 60 * 60 * 1000);
    })
    .catch((err) => console.warn('サービスワーカーを入れられません', err));
}
