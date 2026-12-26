import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  LayoutChangeEvent,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import {
  getGradeCaseTierMeta,
  getGradeSoundTier,
  getOhnePixelSettings,
  GradeCaseTierMeta,
  PendingGradeCase,
} from '@/services/ohnePixelMod';
import {
  CaseAudioController,
  triggerRevealHaptic,
  triggerTickHaptic,
} from '@/services/ohnePixelSounds';
import { hasRealWeight } from '@/utils/grades';

const TILE_WIDTH = 92;
const TILE_GAP = 8;
const TILE_STEP = TILE_WIDTH + TILE_GAP;
const TILE_HEIGHT = 116;
const TOTAL_TILES = 64;
const START_INDEX = 3;
const WIN_INDEX = 48;
const SPIN_DURATION_MS = 4800;

interface RouletteTile {
  key: string;
  value: string;
  meta: GradeCaseTierMeta;
  isWinner: boolean;
}

const WEIGHTED_FILLER_POOL: string[] = [
  '1',
  '1',
  '1+',
  '2-',
  '2',
  '2',
  '2+',
  '3-',
  '3',
  '3',
  '3+',
  '4-',
  '4',
  '4',
  '4+',
  '5-',
  '5',
  '5',
  '5+',
  '6-',
  '6',
];

function pickRandomFillerValue(): string {
  return WEIGHTED_FILLER_POOL[Math.floor(Math.random() * WEIGHTED_FILLER_POOL.length)];
}

function buildRouletteStrip(targetValue: string): {
  tiles: RouletteTile[];
  landingOffsetPx: number;
} {
  const cleanTarget = (targetValue || '3').trim();
  const targetMeta = getGradeCaseTierMeta(cleanTarget);
  const tiles: RouletteTile[] = [];

  for (let i = 0; i < TOTAL_TILES; i++) {
    if (i === WIN_INDEX) {
      tiles.push({
        key: `tile-${i}-win`,
        value: cleanTarget,
        meta: targetMeta,
        isWinner: true,
      });
      continue;
    }

    let val = pickRandomFillerValue();

    // Place dramatic CS:GO near-miss neighbors right beside the winning tile
    if (i === WIN_INDEX - 1 || i === WIN_INDEX + 1) {
      const dramaRoll = Math.random();
      if (targetMeta.tier === 6) {
        val = i === WIN_INDEX - 1 ? '1' : '5+';
      } else if (targetMeta.tier === 1) {
        val = i === WIN_INDEX - 1 ? '6' : '5';
      } else if (dramaRoll < 0.55) {
        val = i === WIN_INDEX - 1 ? '6' : '1';
      } else {
        val = i === WIN_INDEX - 1 ? '5+' : '6';
      }
    }

    tiles.push({
      key: `tile-${i}`,
      value: val,
      meta: getGradeCaseTierMeta(val),
      isWinner: false,
    });
  }

  // Authentic CS:GO randomized off-center needle landing inside the winning tile
  const landingOffsetPx = (Math.random() - 0.5) * (TILE_WIDTH * 0.6);

  return { tiles, landingOffsetPx };
}

function easeOutQuint(t: number): number {
  const inv = 1 - Math.max(0, Math.min(1, t));
  return 1 - inv * inv * inv * inv * inv;
}

export interface GradeCaseModalProps {
  visible: boolean;
  caseItem: PendingGradeCase | null;
  remainingCount?: number;
  onRevealed?: (caseItem: PendingGradeCase) => void;
  onOpenDetails?: (caseItem: PendingGradeCase) => void;
  onNextCase?: () => void;
  onReplayPreview?: () => void;
  onClose: () => void;
}

type ModalStage = 'ready' | 'spinning' | 'revealed';

export const GradeCaseModal: React.FC<GradeCaseModalProps> = ({
  visible,
  caseItem,
  remainingCount = 0,
  onRevealed,
  onOpenDetails,
  onNextCase,
  onReplayPreview,
  onClose,
}) => {
  const { width: windowWidth } = useWindowDimensions();
  const [stage, setStage] = useState<ModalStage>('ready');
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    Math.min(Math.max(windowWidth - 48, 280), 500)
  );
  const [muted, setMuted] = useState<boolean>(() => !getOhnePixelSettings().soundEnabled);
  const [rollSeed, setRollSeed] = useState<number>(0);

  const [translateX] = useState(() => new Animated.Value(0));
  const [revealScale] = useState(() => new Animated.Value(0.75));
  const [revealOpacity] = useState(() => new Animated.Value(0));
  const [glowPulse] = useState(() => new Animated.Value(0.65));

  const audioRef = useRef<CaseAudioController | null>(null);
  const rafRef = useRef<number | null>(null);
  const animRef = useRef<Animated.CompositeAnimation | null>(null);
  const pulseAnimRef = useRef<Animated.CompositeAnimation | null>(null);
  const mutedRef = useRef(muted);
  const didNotifyRevealRef = useRef(false);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const caseKey = caseItem
    ? `${caseItem.grade.id}-${caseItem.grade.value}-${rollSeed}`
    : 'empty';

  const { tiles, landingOffsetPx } = useMemo(() => {
    void caseKey;
    return buildRouletteStrip(caseItem?.grade.value ?? '5');
  }, [caseItem?.grade.value, caseKey]);

  const targetMeta = useMemo(
    () => getGradeCaseTierMeta(caseItem?.grade.value ?? '5'),
    [caseItem?.grade.value]
  );

  const startX = useMemo(
    () => viewportWidth / 2 - (START_INDEX * TILE_STEP + TILE_WIDTH / 2),
    [viewportWidth]
  );
  const targetX = useMemo(
    () =>
      viewportWidth / 2 -
      (WIN_INDEX * TILE_STEP + TILE_WIDTH / 2 + landingOffsetPx),
    [viewportWidth, landingOffsetPx]
  );

  const stopSpinLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (animRef.current) {
      animRef.current.stop();
      animRef.current = null;
    }
  }, []);

  // Prepare / release audio pool cleanly with modal visibility
  useEffect(() => {
    if (!visible) {
      stopSpinLoop();
      if (pulseAnimRef.current) {
        pulseAnimRef.current.stop();
        pulseAnimRef.current = null;
      }
      audioRef.current?.release();
      audioRef.current = null;
      return;
    }

    const ctrl = new CaseAudioController();
    audioRef.current = ctrl;
    void ctrl.prepare();
    let active = true;
    Promise.resolve().then(() => {
      if (active) {
        setMuted(!getOhnePixelSettings().soundEnabled);
      }
    });

    return () => {
      active = false;
      stopSpinLoop();
      if (pulseAnimRef.current) {
        pulseAnimRef.current.stop();
        pulseAnimRef.current = null;
      }
      ctrl.release();
      if (audioRef.current === ctrl) {
        audioRef.current = null;
      }
    };
  }, [visible, stopSpinLoop]);

  // Reset stage & tape position whenever a new caseItem is shown
  useEffect(() => {
    if (!visible || !caseItem) return;
    stopSpinLoop();
    audioRef.current?.stopAllEffects();
    didNotifyRevealRef.current = false;
    translateX.setValue(startX);
    revealScale.setValue(0.75);
    revealOpacity.setValue(0);
    let active = true;
    Promise.resolve().then(() => {
      if (active) {
        setStage('ready');
      }
    });
    return () => {
      active = false;
    };
  }, [visible, caseItem, rollSeed, startX, stopSpinLoop, translateX, revealScale, revealOpacity]);

  const finishAndReveal = useCallback(
    (playRevealEffects: boolean) => {
      if (!caseItem) return;
      stopSpinLoop();
      translateX.setValue(targetX);
      setStage('revealed');

      if (!didNotifyRevealRef.current) {
        didNotifyRevealRef.current = true;
        onRevealed?.(caseItem);
      }

      if (playRevealEffects) {
        const tier = getGradeSoundTier(caseItem.grade.value);
        triggerRevealHaptic(tier);
        void audioRef.current?.playReveal(tier, mutedRef.current);
      } else {
        audioRef.current?.stopAllEffects();
      }

      revealScale.setValue(0.72);
      revealOpacity.setValue(0);
      Animated.parallel([
        Animated.spring(revealScale, {
          toValue: 1,
          friction: 6,
          tension: 120,
          useNativeDriver: true,
        }),
        Animated.timing(revealOpacity, {
          toValue: 1,
          duration: 240,
          useNativeDriver: true,
        }),
      ]).start();

      if (pulseAnimRef.current) {
        pulseAnimRef.current.stop();
      }
      glowPulse.setValue(0.65);
      pulseAnimRef.current = Animated.loop(
        Animated.sequence([
          Animated.timing(glowPulse, {
            toValue: 1,
            duration: 950,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(glowPulse, {
            toValue: 0.65,
            duration: 950,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ])
      );
      pulseAnimRef.current.start();
    },
    [caseItem, glowPulse, onRevealed, revealOpacity, revealScale, stopSpinLoop, targetX, translateX]
  );

  const handleStartSpin = useCallback(() => {
    if (!caseItem || stage !== 'ready') return;
    setStage('spinning');
    translateX.setValue(startX);
    void audioRef.current?.playRandomOpenCase(mutedRef.current);

    const spinStartMs = Date.now();
    let lastCrossedTileIdx = START_INDEX;
    let lastTickFiredMs = 0;

    // Synchronize haptic + metallic CS:GO click ticks with the exact easeOutQuint curve
    const watchTicks = () => {
      const elapsed = Date.now() - spinStartMs;
      const progress = Math.min(1, elapsed / SPIN_DURATION_MS);
      const eased = easeOutQuint(progress);
      const currX = startX + (targetX - startX) * eased;
      const needlePosInTape = viewportWidth / 2 - currX;
      const currTileIdx = Math.floor(needlePosInTape / TILE_STEP);

      if (currTileIdx > lastCrossedTileIdx) {
        lastCrossedTileIdx = currTileIdx;
        const nowMs = Date.now();
        if (nowMs - lastTickFiredMs >= 42) {
          lastTickFiredMs = nowMs;
          triggerTickHaptic();
          audioRef.current?.playTick(mutedRef.current);
        }
      }

      if (progress < 1) {
        rafRef.current = requestAnimationFrame(watchTicks);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(watchTicks);

    const anim = Animated.timing(translateX, {
      toValue: targetX,
      duration: SPIN_DURATION_MS,
      easing: Easing.out(Easing.poly(5)),
      useNativeDriver: true,
    });
    animRef.current = anim;
    anim.start(({ finished }) => {
      if (finished) {
        finishAndReveal(true);
      }
    });
  }, [caseItem, finishAndReveal, stage, startX, targetX, translateX, viewportWidth]);

  const handleSkip = useCallback(() => {
    if (!caseItem || stage === 'revealed') return;
    finishAndReveal(true);
  }, [caseItem, finishAndReveal, stage]);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (next) {
        audioRef.current?.stopAllEffects();
      }
      return next;
    });
  }, []);

  const handleViewportLayout = useCallback((e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 0 && Math.abs(w - viewportWidth) > 2) {
      setViewportWidth(w);
    }
  }, [viewportWidth]);

  const handleReplay = useCallback(() => {
    audioRef.current?.stopAllEffects();
    if (onReplayPreview) {
      onReplayPreview();
    } else {
      setRollSeed((s) => s + 1);
    }
  }, [onReplayPreview]);

  if (!caseItem) return null;

  const { grade, subjectName, isPreview } = caseItem;
  const showWeight = hasRealWeight(grade.weight);
  const isCorrection = Boolean(grade.correction);
  const cleanTeacher = grade.teacher ? grade.teacher.replace(/\s+/g, ' ').trim() : '';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={stage === 'spinning' ? undefined : onClose} />

        <View style={[styles.card, { maxWidth: Math.min(windowWidth - 28, 520) }]}>
          <LinearGradient
            colors={['#111c33', '#0b1222', '#0a0f1d']}
            style={StyleSheet.absoluteFill}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          />

          {/* Top Bar */}
          <View style={styles.topBar}>
            <View style={styles.modPill}>
              <Ionicons name="sparkles" size={12} color="#fbbf24" />
              <Text style={styles.modPillText}>ohnePixel mod</Text>
              {isPreview && <Text style={styles.previewTag}>TEST</Text>}
            </View>

            <View style={styles.topActions}>
              <TouchableOpacity
                onPress={handleToggleMute}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                style={styles.iconBtn}>
                <Ionicons
                  name={muted ? 'volume-mute-outline' : 'volume-high-outline'}
                  size={18}
                  color={muted ? '#64748b' : '#e2e8f0'}
                />
              </TouchableOpacity>

              <TouchableOpacity
                onPress={onClose}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                style={styles.iconBtn}>
                <Ionicons name="close" size={19} color="#94a3b8" />
              </TouchableOpacity>
            </View>
          </View>

          {/* Subject & Context Header (Spoiler-free!) */}
          <View style={styles.headerBlock}>
            <Text style={styles.subjectName} numberOfLines={2}>
              {subjectName}
            </Text>
            <View style={styles.metaPillsRow}>
              <View style={styles.metaPill}>
                <Text style={styles.metaPillText} numberOfLines={1}>
                  {grade.category || 'Ocena'}
                </Text>
              </View>
              {showWeight && (
                <View style={[styles.metaPill, styles.weightPill]}>
                  <Text style={styles.weightPillText}>Waga: {grade.weight}</Text>
                </View>
              )}
              {isCorrection && (
                <View style={[styles.metaPill, styles.correctionPill]}>
                  <Text style={styles.correctionPillText}>Poprawka</Text>
                </View>
              )}
            </View>
          </View>

          {/* CS:GO Roulette Window (Visible in Ready & Spinning; Replaced/Enhanced in Revealed) */}
          {stage !== 'revealed' ? (
            <View style={styles.rouletteSection}>
              <View
                style={styles.rouletteViewport}
                onLayout={handleViewportLayout}>
                <Animated.View
                  style={[
                    styles.rouletteTrack,
                    {
                      width: TOTAL_TILES * TILE_STEP,
                      transform: [{ translateX }],
                    },
                  ]}>
                  {tiles.map((tile) => (
                    <View
                      key={tile.key}
                      style={[
                        styles.tile,
                        {
                          borderColor: tile.meta.isGoldJackpot
                            ? 'rgba(251, 191, 36, 0.7)'
                            : `${tile.meta.accent}45`,
                        },
                      ]}>
                      <LinearGradient
                        colors={
                          tile.meta.isGoldJackpot
                            ? ['rgba(251, 191, 36, 0.34)', 'rgba(180, 83, 9, 0.22)', '#0f172a']
                            : [`${tile.meta.accent}2B`, 'rgba(15, 23, 42, 0.94)']
                        }
                        style={StyleSheet.absoluteFill}
                        start={{ x: 0.5, y: 0 }}
                        end={{ x: 0.5, y: 1 }}
                      />
                      {tile.meta.isGoldJackpot && (
                        <Text style={styles.tileGoldStar}>★</Text>
                      )}
                      <Text
                        style={[
                          styles.tileGradeText,
                          { color: tile.meta.accent },
                        ]}>
                        {tile.value}
                      </Text>
                      <View
                        style={[
                          styles.tileRarityBar,
                          { backgroundColor: tile.meta.accent },
                        ]}
                      />
                    </View>
                  ))}
                </Animated.View>

                {/* Left & Right Shadow Vignettes */}
                <LinearGradient
                  pointerEvents="none"
                  colors={['#0b1222', 'rgba(11, 18, 34, 0.55)', 'transparent']}
                  start={{ x: 0, y: 0.5 }}
                  end={{ x: 1, y: 0.5 }}
                  style={styles.vignetteLeft}
                />
                <LinearGradient
                  pointerEvents="none"
                  colors={['transparent', 'rgba(11, 18, 34, 0.55)', '#0b1222']}
                  start={{ x: 0, y: 0.5 }}
                  end={{ x: 1, y: 0.5 }}
                  style={styles.vignetteRight}
                />

                {/* Center Gold Needle & Pointers */}
                <View pointerEvents="none" style={styles.needleContainer}>
                  <View style={styles.needleTriangleTop} />
                  <View style={styles.needleLine} />
                  <View style={styles.needleTriangleBottom} />
                </View>

                {stage === 'ready' && (
                  <View pointerEvents="none" style={styles.readyOverlayBadge}>
                    <Ionicons name="lock-closed" size={14} color="#fbbf24" />
                    <Text style={styles.readyOverlayText}>Gotowa do otwarcia</Text>
                  </View>
                )}
              </View>

              {/* Action Controls for Ready / Spinning */}
              {stage === 'ready' ? (
                <View style={styles.actionsStack}>
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={handleStartSpin}
                    style={styles.openBtn}>
                    <LinearGradient
                      colors={['#f59e0b', '#d97706']}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={styles.openBtnGradient}>
                      <Ionicons name="cube-outline" size={20} color="#0b1222" />
                      <Text style={styles.openBtnText}>Otwórz skrzynkę</Text>
                    </LinearGradient>
                  </TouchableOpacity>

                  <TouchableOpacity
                    activeOpacity={0.75}
                    onPress={handleSkip}
                    style={styles.skipGhostBtn}>
                    <Text style={styles.skipGhostBtnText}>Pomiń i pokaż od razu</Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View style={styles.spinningFooter}>
                  <Text style={styles.spinningStatus}>Losowanie oceny...</Text>
                  <TouchableOpacity
                    activeOpacity={0.78}
                    onPress={handleSkip}
                    style={styles.skipLiveBtn}>
                    <Ionicons name="play-skip-forward" size={14} color="#e2e8f0" />
                    <Text style={styles.skipLiveBtnText}>Pomiń</Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>
          ) : (
            /* Stage 3: Dramatic Grade Reveal */
            <Animated.View
              style={[
                styles.revealSection,
                {
                  opacity: revealOpacity,
                  transform: [{ scale: revealScale }],
                },
              ]}>
              <View
                style={[
                  styles.rarityBanner,
                  {
                    backgroundColor: targetMeta.bgTint,
                    borderColor: `${targetMeta.accent}66`,
                  },
                ]}>
                <Text style={[styles.rarityBannerText, { color: targetMeta.accent }]}>
                  {targetMeta.rarityLabel}
                </Text>
              </View>

              <View style={styles.revealBadgeWrap}>
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.revealGlowHalo,
                    {
                      backgroundColor: targetMeta.accentGlow,
                      opacity: glowPulse,
                    },
                  ]}
                />
                <View
                  style={[
                    styles.revealGradeBox,
                    {
                      borderColor: targetMeta.accent,
                      backgroundColor: '#0f172a',
                    },
                  ]}>
                  <LinearGradient
                    colors={[`${targetMeta.accent}33`, 'rgba(15, 23, 42, 0.96)']}
                    style={StyleSheet.absoluteFill}
                    start={{ x: 0.5, y: 0 }}
                    end={{ x: 0.5, y: 1 }}
                  />
                  {targetMeta.isGoldJackpot && (
                    <Text style={styles.revealGoldCrown}>★ GOLD ★</Text>
                  )}
                  <Text
                    style={[
                      styles.revealGradeText,
                      { color: targetMeta.accent },
                    ]}>
                    {grade.value}
                  </Text>
                  <View
                    style={[
                      styles.revealBottomBar,
                      { backgroundColor: targetMeta.accent },
                    ]}
                  />
                </View>
              </View>

              {/* Revealed Grade Metadata */}
              <View style={styles.revealMetaBox}>
                {grade.correction?.originalValue ? (
                  <Text style={styles.revealMetaLine}>
                    Poprawiono z:{' '}
                    <Text style={styles.revealMetaHighlight}>
                      {grade.correction.originalValue}
                    </Text>
                  </Text>
                ) : null}
                {cleanTeacher ? (
                  <Text style={styles.revealMetaLine} numberOfLines={1}>
                    Nauczyciel: <Text style={styles.revealMetaHighlight}>{cleanTeacher}</Text>
                  </Text>
                ) : null}
                {grade.date ? (
                  <Text style={styles.revealMetaLine}>
                    Data: <Text style={styles.revealMetaHighlight}>{grade.date}</Text>
                  </Text>
                ) : null}
                {grade.comment ? (
                  <Text style={styles.revealCommentText} numberOfLines={3}>
                    „{grade.comment}”
                  </Text>
                ) : null}
              </View>

              {/* Post-Reveal Buttons */}
              <View style={styles.revealActionsRow}>
                {isPreview ? (
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={handleReplay}
                    style={[styles.primaryRevealBtn, { backgroundColor: '#f59e0b' }]}>
                    <Ionicons name="refresh" size={16} color="#0b1222" />
                    <Text style={[styles.primaryRevealBtnText, { color: '#0b1222' }]}>
                      Losuj ponownie
                    </Text>
                  </TouchableOpacity>
                ) : remainingCount > 0 && onNextCase ? (
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={onNextCase}
                    style={[styles.primaryRevealBtn, { backgroundColor: '#f59e0b' }]}>
                    <Ionicons name="cube-outline" size={16} color="#0b1222" />
                    <Text style={[styles.primaryRevealBtnText, { color: '#0b1222' }]}>
                      Następna skrzynka ({remainingCount})
                    </Text>
                  </TouchableOpacity>
                ) : onOpenDetails ? (
                  <TouchableOpacity
                    activeOpacity={0.85}
                    onPress={() => onOpenDetails(caseItem)}
                    style={[styles.primaryRevealBtn, { backgroundColor: '#3b82f6' }]}>
                    <Ionicons name="document-text-outline" size={16} color="#ffffff" />
                    <Text style={styles.primaryRevealBtnText}>Szczegóły oceny</Text>
                  </TouchableOpacity>
                ) : null}

                <TouchableOpacity
                  activeOpacity={0.8}
                  onPress={onClose}
                  style={styles.secondaryRevealBtn}>
                  <Text style={styles.secondaryRevealBtnText}>Zamknij</Text>
                </TouchableOpacity>
              </View>
            </Animated.View>
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.84)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 14,
  },
  card: {
    width: '100%',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.32)',
    overflow: 'hidden',
    padding: 18,
    backgroundColor: '#0b1222',
    ...Platform.select({
      ios: {
        shadowColor: '#000',
        shadowOpacity: 0.55,
        shadowRadius: 24,
        shadowOffset: { width: 0, height: 12 },
      },
      android: {
        elevation: 16,
      },
    }),
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  modPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.4)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  modPillText: {
    color: '#fbbf24',
    fontSize: 11.5,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  previewTag: {
    color: '#0b1222',
    backgroundColor: '#fbbf24',
    fontSize: 9.5,
    fontWeight: '900',
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(30, 41, 59, 0.85)',
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerBlock: {
    alignItems: 'center',
    marginBottom: 16,
    gap: 8,
  },
  subjectName: {
    color: '#f8fafc',
    fontSize: 21,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: -0.2,
  },
  metaPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 6,
  },
  metaPill: {
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.6)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    maxWidth: '100%',
  },
  metaPillText: {
    color: '#cbd5e1',
    fontSize: 12,
    fontWeight: '600',
  },
  weightPill: {
    backgroundColor: 'rgba(59, 130, 246, 0.16)',
    borderColor: 'rgba(59, 130, 246, 0.45)',
  },
  weightPillText: {
    color: '#60a5fa',
    fontSize: 12,
    fontWeight: '700',
  },
  correctionPill: {
    backgroundColor: 'rgba(16, 185, 129, 0.16)',
    borderColor: 'rgba(16, 185, 129, 0.45)',
  },
  correctionPillText: {
    color: '#34d399',
    fontSize: 12,
    fontWeight: '700',
  },
  rouletteSection: {
    gap: 16,
  },
  rouletteViewport: {
    height: TILE_HEIGHT + 24,
    borderRadius: 14,
    backgroundColor: '#070d19',
    borderWidth: 1.5,
    borderColor: 'rgba(245, 158, 11, 0.42)',
    overflow: 'hidden',
    justifyContent: 'center',
  },
  rouletteTrack: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: TILE_GAP,
  },
  tile: {
    width: TILE_WIDTH,
    height: TILE_HEIGHT,
    borderRadius: 11,
    borderWidth: 1,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0f172a',
  },
  tileGoldStar: {
    position: 'absolute',
    top: 8,
    color: '#fbbf24',
    fontSize: 13,
    fontWeight: '900',
  },
  tileGradeText: {
    fontSize: 34,
    fontWeight: '900',
    includeFontPadding: false,
    textAlign: 'center',
  },
  tileRarityBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 6,
  },
  vignetteLeft: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 54,
  },
  vignetteRight: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: 54,
  },
  needleContainer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: '50%',
    marginLeft: -8,
    width: 16,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  needleLine: {
    flex: 1,
    width: 2.5,
    backgroundColor: '#fbbf24',
    shadowColor: '#fbbf24',
    shadowOpacity: 0.9,
    shadowRadius: 6,
    elevation: 4,
  },
  needleTriangleTop: {
    width: 0,
    height: 0,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderTopWidth: 8,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: '#fbbf24',
  },
  needleTriangleBottom: {
    width: 0,
    height: 0,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderBottomWidth: 8,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: '#fbbf24',
  },
  readyOverlayBadge: {
    position: 'absolute',
    bottom: 10,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(11, 18, 34, 0.88)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.45)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  readyOverlayText: {
    color: '#fde68a',
    fontSize: 11,
    fontWeight: '700',
  },
  actionsStack: {
    gap: 10,
  },
  openBtn: {
    borderRadius: 14,
    overflow: 'hidden',
  },
  openBtnGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    paddingHorizontal: 20,
  },
  openBtnText: {
    color: '#0b1222',
    fontSize: 16,
    fontWeight: '900',
    letterSpacing: 0.2,
  },
  skipGhostBtn: {
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.55)',
    backgroundColor: 'rgba(15, 23, 42, 0.6)',
  },
  skipGhostBtnText: {
    color: '#94a3b8',
    fontSize: 13.5,
    fontWeight: '600',
  },
  spinningFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingTop: 2,
  },
  spinningStatus: {
    color: '#94a3b8',
    fontSize: 13,
    fontWeight: '600',
  },
  skipLiveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(30, 41, 59, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(100, 116, 139, 0.6)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
  },
  skipLiveBtnText: {
    color: '#e2e8f0',
    fontSize: 13,
    fontWeight: '700',
  },
  revealSection: {
    alignItems: 'center',
    gap: 14,
  },
  rarityBanner: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  rarityBannerText: {
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  revealBadgeWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    marginVertical: 4,
  },
  revealGlowHalo: {
    position: 'absolute',
    width: 158,
    height: 158,
    borderRadius: 79,
  },
  revealGradeBox: {
    width: 126,
    height: 126,
    borderRadius: 22,
    borderWidth: 2,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  revealGoldCrown: {
    position: 'absolute',
    top: 10,
    color: '#fbbf24',
    fontSize: 10.5,
    fontWeight: '900',
    letterSpacing: 1,
  },
  revealGradeText: {
    fontSize: 52,
    fontWeight: '900',
    includeFontPadding: false,
    textAlign: 'center',
  },
  revealBottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 7,
  },
  revealMetaBox: {
    width: '100%',
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(51, 65, 85, 0.65)',
    borderRadius: 14,
    padding: 12,
    gap: 5,
  },
  revealMetaLine: {
    color: '#94a3b8',
    fontSize: 12.5,
    fontWeight: '500',
  },
  revealMetaHighlight: {
    color: '#f8fafc',
    fontWeight: '700',
  },
  revealCommentText: {
    color: '#cbd5e1',
    fontSize: 12.5,
    fontStyle: 'italic',
    marginTop: 4,
    lineHeight: 18,
  },
  revealActionsRow: {
    width: '100%',
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  primaryRevealBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 13,
    paddingHorizontal: 14,
    borderRadius: 13,
  },
  primaryRevealBtnText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '800',
  },
  secondaryRevealBtn: {
    paddingVertical: 13,
    paddingHorizontal: 16,
    borderRadius: 13,
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
    borderWidth: 1,
    borderColor: 'rgba(71, 85, 105, 0.65)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryRevealBtnText: {
    color: '#cbd5e1',
    fontSize: 14,
    fontWeight: '700',
  },
});
