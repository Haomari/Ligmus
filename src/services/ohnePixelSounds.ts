import { Directory, File, Paths } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import * as Haptics from 'expo-haptics';
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { Platform } from 'react-native';
import {
  getOhnePixelSettings,
  GradeSoundTier,
  saveOhnePixelSettings,
} from './ohnePixelMod';

// Static asset requires so Metro bundles all default sound clips cleanly
const BUNDLED_TICK_SOUND = require('../../assets/sounds/ohnePixel/tick.wav');
const BUNDLED_OPEN_CASE_SOUNDS: number[] = [
  require('../../assets/sounds/ohnePixel/open_gold.mp3'),
  require('../../assets/sounds/ohnePixel/open_titan_holo.mp3'),
];
const BUNDLED_GRADE_SOUNDS: Record<GradeSoundTier, number> = {
  1: require('../../assets/sounds/ohnePixel/grade_1.mp3'),
  2: require('../../assets/sounds/ohnePixel/grade_2.mp3'),
  3: require('../../assets/sounds/ohnePixel/grade_3.mp3'),
  4: require('../../assets/sounds/ohnePixel/grade_4.mp3'),
  5: require('../../assets/sounds/ohnePixel/grade_5.mp3'),
  6: require('../../assets/sounds/ohnePixel/grade_6.mp3'),
};

export const DEFAULT_GRADE_SOUND_LABELS: Record<GradeSoundTier, string> = {
  1: 'Domyślny (Scheisse)',
  2: 'Domyślny (NEIN)',
  3: 'Domyślny (VAS!)',
  4: 'Domyślny (TSAK)',
  5: 'Domyślny (OH GOLD!)',
  6: 'Domyślny (Huntsman ★)',
};

const CUSTOM_SOUNDS_SUBDIR = 'ligmus_ohnepixel_sounds';
let audioModeConfigured = false;
let activePreviewPlayer: AudioPlayer | null = null;

async function ensureAudioModeConfigured(): Promise<void> {
  if (audioModeConfigured || Platform.OS === 'web') return;
  audioModeConfigured = true;
  try {
    await setAudioModeAsync({
      playsInSilentMode: false, // Respect phone silent switch at school
      allowsRecording: false,
      shouldPlayInBackground: false,
      interruptionMode: 'mixWithOthers',
    });
  } catch {
    audioModeConfigured = false;
  }
}

function getCustomSoundsDir(): Directory {
  const dir = new Directory(Paths.document, CUSTOM_SOUNDS_SUBDIR);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function resolveGradeSoundSource(tier: GradeSoundTier): number | { uri: string } {
  const settings = getOhnePixelSettings();
  const custom = settings.customSounds[tier];
  if (custom?.uri) {
    if (Platform.OS === 'web') {
      return { uri: custom.uri };
    }
    try {
      const f = new File(custom.uri);
      if (f.exists) {
        return { uri: custom.uri };
      }
    } catch {
      // Fall back to bundled clip if custom file was deleted externally
    }
  }
  return BUNDLED_GRADE_SOUNDS[tier];
}

export function triggerTickHaptic(): void {
  if (Platform.OS === 'web') return;
  const settings = getOhnePixelSettings();
  if (!settings.hapticsEnabled) return;
  try {
    void Haptics.selectionAsync();
  } catch {
    // Ignore haptic errors on unsupported devices
  }
}

export function triggerRevealHaptic(tier: GradeSoundTier): void {
  if (Platform.OS === 'web') return;
  const settings = getOhnePixelSettings();
  if (!settings.hapticsEnabled) return;
  try {
    if (tier >= 5) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      if (tier === 6) {
        setTimeout(() => {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
        }, 120);
      }
    } else if (tier >= 3) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    } else {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    }
  } catch {
    // Ignore haptic errors
  }
}

/**
 * Lightweight audio session manager for a single GradeCaseModal lifecycle.
 * Uses a rotating 3-player pool for crisp, overlap-capable CS:GO roulette ticks
 * plus a dedicated player for the tier 1–6 reveal sound.
 */
export class CaseAudioController {
  private tickPool: AudioPlayer[] = [];
  private tickCursor = 0;
  private openPlayer: AudioPlayer | null = null;
  private revealPlayer: AudioPlayer | null = null;
  private released = false;

  async prepare(): Promise<void> {
    if (this.released) return;
    await ensureAudioModeConfigured();
    if (this.released || this.tickPool.length > 0) return;
    try {
      for (let i = 0; i < 3; i++) {
        const p = createAudioPlayer(BUNDLED_TICK_SOUND, {
          keepAudioSessionActive: true,
        });
        p.volume = 0.65;
        this.tickPool.push(p);
      }
    } catch {
      // Audio playback gracefully disabled if runtime cannot allocate players
    }
  }

  playTick(mutedOverride?: boolean): void {
    if (this.released || mutedOverride) return;
    const settings = getOhnePixelSettings();
    if (!settings.soundEnabled) return;
    if (this.tickPool.length === 0) return;

    const player = this.tickPool[this.tickCursor % this.tickPool.length];
    this.tickCursor += 1;
    try {
      void player.seekTo(0);
      player.play();
    } catch {
      // Ignore transient playback error
    }
  }

  async playRandomOpenCase(mutedOverride?: boolean): Promise<void> {
    if (this.released || mutedOverride) return;
    const settings = getOhnePixelSettings();
    if (!settings.soundEnabled) return;
    if (BUNDLED_OPEN_CASE_SOUNDS.length === 0) return;

    await ensureAudioModeConfigured();
    if (this.released) return;

    this.stopOpenCase();
    try {
      const picked =
        BUNDLED_OPEN_CASE_SOUNDS[Math.floor(Math.random() * BUNDLED_OPEN_CASE_SOUNDS.length)];
      const player = createAudioPlayer(picked, {
        keepAudioSessionActive: true,
      });
      player.volume = 0.86;
      this.openPlayer = player;
      player.play();
    } catch {
      // Ignore playback error
    }
  }

  stopOpenCase(): void {
    if (this.openPlayer) {
      try {
        this.openPlayer.pause();
        this.openPlayer.release();
      } catch {
        // Ignore release errors
      }
      this.openPlayer = null;
    }
  }

  async playReveal(tier: GradeSoundTier, mutedOverride?: boolean): Promise<void> {
    if (this.released || mutedOverride) return;
    const settings = getOhnePixelSettings();
    if (!settings.soundEnabled) return;

    await ensureAudioModeConfigured();
    if (this.released) return;

    this.stopOpenCase();
    this.stopReveal();
    try {
      const source = resolveGradeSoundSource(tier);
      const player = createAudioPlayer(source, {
        keepAudioSessionActive: true,
      });
      player.volume = 0.94;
      this.revealPlayer = player;
      player.play();
    } catch {
      // Ignore playback error
    }
  }

  stopReveal(): void {
    if (this.revealPlayer) {
      try {
        this.revealPlayer.pause();
        this.revealPlayer.release();
      } catch {
        // Ignore release errors
      }
      this.revealPlayer = null;
    }
  }

  stopAllEffects(): void {
    this.stopOpenCase();
    this.stopReveal();
  }

  release(): void {
    this.released = true;
    this.stopAllEffects();
    for (const p of this.tickPool) {
      try {
        p.pause();
        p.release();
      } catch {
        // Ignore release errors
      }
    }
    this.tickPool = [];
  }
}

export async function previewGradeSoundAsync(tier: GradeSoundTier): Promise<void> {
  await ensureAudioModeConfigured();
  if (activePreviewPlayer) {
    try {
      activePreviewPlayer.pause();
      activePreviewPlayer.release();
    } catch {
      // Ignore
    }
    activePreviewPlayer = null;
  }
  try {
    const source = resolveGradeSoundSource(tier);
    const player = createAudioPlayer(source, { keepAudioSessionActive: true });
    player.volume = 0.92;
    activePreviewPlayer = player;
    player.play();
  } catch {
    // Ignore preview errors
  }
}

export function stopPreviewGradeSound(): void {
  if (!activePreviewPlayer) return;
  try {
    activePreviewPlayer.pause();
    activePreviewPlayer.release();
  } catch {
    // Ignore
  }
  activePreviewPlayer = null;
}

export async function pickCustomGradeSoundAsync(
  tier: GradeSoundTier
): Promise<{ ok: boolean; canceled?: boolean; name?: string; error?: string }> {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['audio/*'],
      multiple: false,
      copyToCacheDirectory: true,
    });

    if (result.canceled || !result.assets || result.assets.length === 0) {
      return { ok: false, canceled: true };
    }

    const asset = result.assets[0];
    const cleanName = (asset.name || `ocena_${tier}.mp3`).trim();
    let finalUri = asset.uri;

    if (Platform.OS !== 'web') {
      const extMatch = cleanName.match(/\.([a-zA-Z0-9]{2,5})$/);
      const ext = extMatch ? extMatch[1].toLowerCase() : 'mp3';
      const dir = getCustomSoundsDir();

      // Remove any previous custom file for this tier
      for (const oldExt of ['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac', 'opus']) {
        try {
          const oldFile = new File(dir, `custom_grade_${tier}.${oldExt}`);
          if (oldFile.exists) oldFile.delete();
        } catch {
          // Ignore cleanup errors
        }
      }

      const destFile = new File(dir, `custom_grade_${tier}.${ext}`);
      const srcFile = new File(asset.uri);
      srcFile.copy(destFile);
      finalUri = destFile.uri;
    }

    const current = getOhnePixelSettings();
    saveOhnePixelSettings({
      customSounds: {
        ...current.customSounds,
        [tier]: {
          uri: finalUri,
          name: cleanName,
        },
      },
    });

    return { ok: true, name: cleanName };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Nie udało się zaimportować pliku dźwiękowego.',
    };
  }
}

export function resetCustomGradeSound(tier: GradeSoundTier): void {
  const current = getOhnePixelSettings();
  const prev = current.customSounds[tier];
  if (prev?.uri && Platform.OS !== 'web') {
    try {
      const f = new File(prev.uri);
      if (f.exists) f.delete();
    } catch {
      // Ignore cleanup errors
    }
  }
  const nextCustom = { ...current.customSounds };
  delete nextCustom[tier];
  saveOhnePixelSettings({ customSounds: nextCustom });
}
