import React, { useEffect } from 'react';
import { Monitor, Music, RotateCcw, Sliders, Volume2, VolumeX, X } from 'lucide-react';
import { DEFAULT_SETTINGS, GameSettings } from '../game/settings';
import { sound } from '../game/sound';

interface SettingsModalProps {
  open: boolean;
  settings: GameSettings;
  onChange: (next: GameSettings) => void;
  onReset: () => void;
  onClose: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  onChange,
  onReset,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const update = <K extends keyof GameSettings>(key: K, value: GameSettings[K]) => {
    onChange({ ...settings, [key]: value });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        className="bw-panel rounded-2xl w-full max-w-xl max-h-[90vh] flex flex-col overflow-hidden text-stone-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-[#4a3c22]">
          <div className="flex items-center gap-2.5">
            <Sliders className="w-5 h-5 text-[#fbd85d]" />
            <h2 id="settings-modal-title" className="font-pixel text-lg sm:text-xl text-[#fbd85d] tracking-tight">
              Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Settings"
            className="bw-bronze-btn rounded-lg p-1.5 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="overflow-y-auto bw-scroll px-6 py-5 space-y-5">
          {/* AUDIO */}
          <section className="space-y-3.5">
            <div className="flex items-center justify-between border-b border-[#4a3c22]/70 pb-1.5">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[#cbbd9b]">
                <Volume2 className="w-4 h-4 text-[#fbd85d]" />
                <span>Audio</span>
              </div>
              <button
                type="button"
                onClick={() => sound.unitProduce('m_elephant', 'mammals')}
                className="bw-bronze-btn rounded px-2.5 py-1 text-[11px] font-bold cursor-pointer whitespace-nowrap"
              >
                Test Sound
              </button>
            </div>

            {/* Master Volume */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="set-master-vol" className="font-semibold text-stone-100">
                  Master Volume
                </label>
                <span className="font-data font-bold text-[#fbd85d]">{settings.masterVolume}%</span>
              </div>
              <input
                id="set-master-vol"
                type="range"
                min={0}
                max={100}
                step={1}
                value={settings.masterVolume}
                onChange={(e) => update('masterVolume', Number(e.target.value))}
                className="w-full accent-[#e8b43c] cursor-pointer h-2"
              />
            </div>

            {/* Unit & Combat SFX */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="set-sfx-vol" className="font-semibold text-stone-100">
                  Unit &amp; Combat SFX
                </label>
                <div className="flex items-center gap-2">
                  <span className="font-data font-bold text-[#fbd85d]">
                    {settings.sfxMuted ? 'Muted' : `${settings.sfxVolume}%`}
                  </span>
                  <button
                    type="button"
                    onClick={() => update('sfxMuted', !settings.sfxMuted)}
                    className={`rounded px-2 py-0.5 text-[11px] font-bold border cursor-pointer whitespace-nowrap inline-flex items-center gap-1 ${
                      settings.sfxMuted
                        ? 'bg-rose-950/80 border-rose-500/80 text-rose-200'
                        : 'bg-[#251e12] border-[#6b542a] text-[#d6cbb0] hover:border-[#e8b43c]'
                    }`}
                  >
                    {settings.sfxMuted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
                    <span>{settings.sfxMuted ? 'Off' : 'On'}</span>
                  </button>
                </div>
              </div>
              <input
                id="set-sfx-vol"
                type="range"
                min={0}
                max={100}
                step={1}
                disabled={settings.sfxMuted}
                value={settings.sfxVolume}
                onChange={(e) => update('sfxVolume', Number(e.target.value))}
                className="w-full accent-[#e8b43c] cursor-pointer disabled:opacity-45 h-2"
              />
            </div>

            {/* Battle Music Theme */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="set-music-vol" className="font-semibold text-stone-100 inline-flex items-center gap-1.5">
                  <Music className="w-3.5 h-3.5 text-[#fbd85d]" />
                  <span>Menu &amp; Battle Music</span>
                </label>
                <div className="flex items-center gap-2">
                  <span className="font-data font-bold text-[#fbd85d]">
                    {settings.musicMuted ? 'Muted' : `${settings.musicVolume}%`}
                  </span>
                  <button
                    type="button"
                    onClick={() => update('musicMuted', !settings.musicMuted)}
                    className={`rounded px-2 py-0.5 text-[11px] font-bold border cursor-pointer whitespace-nowrap inline-flex items-center gap-1 ${
                      settings.musicMuted
                        ? 'bg-rose-950/80 border-rose-500/80 text-rose-200'
                        : 'bg-[#251e12] border-[#6b542a] text-[#d6cbb0] hover:border-[#e8b43c]'
                    }`}
                  >
                    {settings.musicMuted ? <VolumeX className="w-3 h-3" /> : <Music className="w-3 h-3" />}
                    <span>{settings.musicMuted ? 'Off' : 'On'}</span>
                  </button>
                </div>
              </div>
              <input
                id="set-music-vol"
                type="range"
                min={0}
                max={100}
                step={1}
                disabled={settings.musicMuted}
                value={settings.musicVolume}
                onChange={(e) => update('musicVolume', Number(e.target.value))}
                className="w-full accent-[#e8b43c] cursor-pointer disabled:opacity-45 h-2"
              />
            </div>

            {/* AI Voice Announcer */}
            <button
              type="button"
              onClick={() => update('voiceAnnouncer', !settings.voiceAnnouncer)}
              className={`w-full rounded-lg px-3.5 py-2.5 border text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                settings.voiceAnnouncer
                  ? 'bg-[#2f2513] border-[#e8b43c] text-stone-100'
                  : 'bg-[#17120b] border-[#4b3e24] text-[#b5a784]'
              }`}
            >
              <div>
                <div className="text-xs font-semibold">AI Voice Announcer</div>
                <div className="text-[11px] text-[#9b8f74]">
                  Spoken Taxon-themed voice alerts for on-screen battle messages
                </div>
              </div>
              <span className="font-data text-[11px] font-bold text-[#fbd85d] shrink-0">
                {settings.voiceAnnouncer ? 'ON' : 'OFF'}
              </span>
            </button>
          </section>

          {/* DISPLAY */}
          <section className="space-y-3.5">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[#cbbd9b] border-b border-[#4a3c22]/70 pb-1.5">
              <Monitor className="w-4 h-4 text-[#fbd85d]" />
              <span>Display</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="set-contrast" className="font-semibold text-stone-100">
                    Contrast
                  </label>
                  <span className="font-data font-bold text-[#fbd85d]">{settings.contrast}%</span>
                </div>
                <input
                  id="set-contrast"
                  type="range"
                  min={75}
                  max={135}
                  step={1}
                  value={settings.contrast}
                  onChange={(e) => update('contrast', Number(e.target.value))}
                  className="w-full accent-[#e8b43c] cursor-pointer h-2"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="set-brightness" className="font-semibold text-stone-100">
                    Brightness
                  </label>
                  <span className="font-data font-bold text-[#fbd85d]">{settings.brightness}%</span>
                </div>
                <input
                  id="set-brightness"
                  type="range"
                  min={80}
                  max={125}
                  step={1}
                  value={settings.brightness}
                  onChange={(e) => update('brightness', Number(e.target.value))}
                  className="w-full accent-[#e8b43c] cursor-pointer h-2"
                />
              </div>
            </div>
          </section>

          {/* CONTROLS & HUD */}
          <section className="space-y-3.5">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[#cbbd9b] border-b border-[#4a3c22]/70 pb-1.5">
              <Sliders className="w-4 h-4 text-[#fbd85d]" />
              <span>Camera &amp; Battlefield</span>
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="set-cam-speed" className="font-semibold text-stone-100">
                  Camera Scroll Speed
                </label>
                <span className="font-data font-bold text-[#fbd85d]">{settings.cameraSpeed}%</span>
              </div>
              <input
                id="set-cam-speed"
                type="range"
                min={50}
                max={200}
                step={5}
                value={settings.cameraSpeed}
                onChange={(e) => update('cameraSpeed', Number(e.target.value))}
                className="w-full accent-[#e8b43c] cursor-pointer h-2"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => update('screenShake', !settings.screenShake)}
                className={`rounded-lg px-3.5 py-2.5 border text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                  settings.screenShake
                    ? 'bg-[#2f2513] border-[#e8b43c] text-stone-100'
                    : 'bg-[#17120b] border-[#4b3e24] text-[#b5a784]'
                }`}
              >
                <span className="text-xs font-semibold">Combat Screen Shake</span>
                <span className="font-data text-[11px] font-bold text-[#fbd85d]">
                  {settings.screenShake ? 'ON' : 'OFF'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => update('alwaysShowHealthBars', !settings.alwaysShowHealthBars)}
                className={`rounded-lg px-3.5 py-2.5 border text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                  settings.alwaysShowHealthBars
                    ? 'bg-[#2f2513] border-[#e8b43c] text-stone-100'
                    : 'bg-[#17120b] border-[#4b3e24] text-[#b5a784]'
                }`}
              >
                <span className="text-xs font-semibold">Always Show Health Bars</span>
                <span className="font-data text-[11px] font-bold text-[#fbd85d]">
                  {settings.alwaysShowHealthBars ? 'ON' : 'OFF'}
                </span>
              </button>
            </div>
          </section>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-6 py-3.5 border-t border-[#4a3c22] bg-[#16110a]">
          <button
            type="button"
            onClick={() => {
              onReset();
              sound.select('mammals');
            }}
            disabled={
              settings.masterVolume === DEFAULT_SETTINGS.masterVolume &&
              settings.sfxVolume === DEFAULT_SETTINGS.sfxVolume &&
              settings.musicVolume === DEFAULT_SETTINGS.musicVolume &&
              settings.sfxMuted === DEFAULT_SETTINGS.sfxMuted &&
              settings.musicMuted === DEFAULT_SETTINGS.musicMuted &&
              settings.contrast === DEFAULT_SETTINGS.contrast &&
              settings.brightness === DEFAULT_SETTINGS.brightness &&
              settings.cameraSpeed === DEFAULT_SETTINGS.cameraSpeed &&
              settings.screenShake === DEFAULT_SETTINGS.screenShake &&
              settings.alwaysShowHealthBars === DEFAULT_SETTINGS.alwaysShowHealthBars &&
              settings.voiceAnnouncer === DEFAULT_SETTINGS.voiceAnnouncer
            }
            className="bw-bronze-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset Defaults</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="bw-gold-btn rounded-lg px-6 py-2 text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
