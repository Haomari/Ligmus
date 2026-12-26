import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { Directory } from 'expo-file-system';
import { useFocusEffect, useRouter } from 'expo-router';
import { getEffectiveBottomInset, WIDE_LAYOUT_BREAKPOINT } from '@/constants/layout';
import { useLibrus } from '@/context/LibrusContext';
import { librusClient } from '@/services/librusClient';
import {
  clearDiagnosticLogs,
  DiagnosticLogEntry,
  formatDiagnosticLogsText,
  getDiagnosticLogs,
  subscribeDiagnosticLogs,
} from '@/services/logger';
import {
  clampSyncInterval,
  DEFAULT_SYNC_SETTINGS,
  formatClockTime,
  getNotificationPermissionStatus,
  getSyncSettings,
  isExpoGo,
  MIN_SYNC_INTERVAL_MINUTES,
  NotificationPermissionStatus,
  requestNotificationPermissions,
  runManualBackgroundSyncTestAsync,
  saveSyncSettings,
  sendTestNotificationAsync,
  SyncCategoryPrefs,
  SyncSettings,
} from '@/services/backgroundSync';
import {
  DEFAULT_EXCUSE_PRESETS,
  formatDownloadFolderLabel,
  getAutoUpdateEnabled,
  getCurrentSchoolYearId,
  getDownloadFolderUri,
  getExcusePresetsStore,
  getUpdateChannel,
  onAutoUpdateSettingChange,
  saveAutoUpdateEnabled,
  saveDownloadFolderUri,
  saveExcusePresetsStore,
  saveUpdateChannel,
  UpdateChannel,
} from '@/services/fileCache';
import { ExcusePreset, ExcusePresetsStore } from '@/types/librus';
import { formatShortStudentSignature } from '@/components/message-compose-modal';
import { ToastBanner } from '@/components/toast-banner';
import {
  APP_VERSION,
  checkForAppUpdate,
  formatVersionTag,
  getMockPreviewUpdate,
  UpdateCheckResult,
} from '@/services/updateService';
import { UpdateModal } from '@/components/update-modal';
import { GradeCaseModal } from '@/components/grade-case-modal';
import {
  createMockPreviewGradeCase,
  getGradeCaseTierMeta,
  GradeSoundTier,
  PendingGradeCase,
} from '@/services/ohnePixelMod';
import {
  DEFAULT_GRADE_SOUND_LABELS,
  pickCustomGradeSoundAsync,
  previewGradeSoundAsync,
  resetCustomGradeSound,
  stopPreviewGradeSound,
} from '@/services/ohnePixelSounds';

const MAX_EXCUSE_PRESETS = 8;
const GRADE_SOUND_TIERS: GradeSoundTier[] = [1, 2, 3, 4, 5, 6];

export default function SettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isWideScreen = windowWidth >= WIDE_LAYOUT_BREAKPOINT;
  const effectiveBottomInset = getEffectiveBottomInset(insets.bottom, isWideScreen);
  const {
    student,
    hiddenTerminarzStore,
    restoreHiddenTerminarzEvent,
    restoreHiddenTerminarzRule,
    clearAllHiddenTerminarz,
    clearLocalCacheAndRefresh,
    authInvalidState,
    savedLogin,
    openCredentialsModal,
    logout,
    ohnePixelSettings,
    updateOhnePixelSettings,
  } = useLibrus();

  const [syncSettings, setSyncSettings] = useState<SyncSettings>(DEFAULT_SYNC_SETTINGS);
  const [customIntervalText, setCustomIntervalText] = useState<string>(
    String(DEFAULT_SYNC_SETTINGS.intervalMinutes)
  );
  const [intervalMinHint, setIntervalMinHint] = useState<boolean>(false);
  const [notifPermission, setNotifPermission] =
    useState<NotificationPermissionStatus>('unavailable');
  const [testingNotif, setTestingNotif] = useState<boolean>(false);
  const [runningManualSync, setRunningManualSync] = useState<boolean>(false);
  const [timePickerTarget, setTimePickerTarget] = useState<'start' | 'end' | null>(null);
  const [pickerHour, setPickerHour] = useState<number>(22);
  const [pickerMinute, setPickerMinute] = useState<number>(0);
  const [pickerHourText, setPickerHourText] = useState<string>('22');
  const [pickerMinuteText, setPickerMinuteText] = useState<string>('00');
  const [excuseStore, setExcuseStore] = useState<ExcusePresetsStore>(() =>
    getExcusePresetsStore()
  );
  const [showExcuseAdvanced, setShowExcuseAdvanced] = useState<boolean>(() => {
    const initial = getExcusePresetsStore();
    return Boolean(
      initial.customEducatorName.trim() || initial.customSignature.trim()
    );
  });
  const [downloadFolderUri, setDownloadFolderUri] = useState<string | null>(() =>
    getDownloadFolderUri()
  );
  const [updateChannel, setUpdateChannel] = useState<UpdateChannel>(() =>
    getUpdateChannel(APP_VERSION)
  );
  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState<boolean>(() =>
    getAutoUpdateEnabled()
  );
  const [clearingCache, setClearingCache] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateModalInfo, setUpdateModalInfo] = useState<UpdateCheckResult | null>(null);
  const [diagModalVisible, setDiagModalVisible] = useState(false);
  const [diagLogs, setDiagLogs] = useState<DiagnosticLogEntry[]>(() => getDiagnosticLogs());
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [showOhnePixelSounds, setShowOhnePixelSounds] = useState(false);
  const [previewCaseItem, setPreviewCaseItem] = useState<PendingGradeCase | null>(null);
  const [previewForcedTier, setPreviewForcedTier] = useState<GradeSoundTier | undefined>(
    undefined
  );

  useEffect(() => {
    getSyncSettings().then((loaded) => {
      setSyncSettings(loaded);
      setCustomIntervalText(String(loaded.intervalMinutes));
    });
    getNotificationPermissionStatus().then(setNotifPermission);
    const unsubAutoUpdate = onAutoUpdateSettingChange((next) => {
      setAutoUpdateEnabled(next);
    });
    const unsubDiagLogs = subscribeDiagnosticLogs(() => {
      setDiagLogs(getDiagnosticLogs());
    });
    return () => {
      unsubAutoUpdate();
      unsubDiagLogs();
      stopPreviewGradeSound();
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      Promise.resolve().then(() => {
        if (!active) return;
        setExcuseStore(getExcusePresetsStore());
        setDownloadFolderUri(getDownloadFolderUri());
        setUpdateChannel(getUpdateChannel(APP_VERSION));
        setAutoUpdateEnabled(getAutoUpdateEnabled());
        setDiagLogs(getDiagnosticLogs());
        getNotificationPermissionStatus().then((st) => {
          if (active) setNotifPermission(st);
        });
      });
      return () => {
        active = false;
      };
    }, [])
  );

  const handleCopyDiagLogs = async () => {
    const formatted = formatDiagnosticLogsText();
    try {
      if (
        Platform.OS === 'web' &&
        typeof navigator !== 'undefined' &&
        navigator.clipboard?.writeText
      ) {
        await navigator.clipboard.writeText(formatted);
      } else {
        await Share.share({ message: formatted });
      }
      setCopiedLogs(true);
      setTimeout(() => {
        setCopiedLogs(false);
      }, 2000);
    } catch {
      Alert.alert('Błąd', 'Nie udało się skopiować ani udostępnić logów.');
    }
  };

  const handleClearDiagLogs = () => {
    clearDiagnosticLogs();
    setDiagLogs(getDiagnosticLogs());
    setCopiedLogs(false);
  };

  const activePreset: ExcusePreset = useMemo(() => {
    return (
      excuseStore.presets.find((p) => p.id === excuseStore.activePresetId) ??
      excuseStore.presets[0] ??
      DEFAULT_EXCUSE_PRESETS[0]
    );
  }, [excuseStore.presets, excuseStore.activePresetId]);

  const updateActivePreset = (patch: Partial<ExcusePreset>) => {
    setExcuseStore((prev) => ({
      ...prev,
      presets: prev.presets.map((p) =>
        p.id === activePreset.id ? { ...p, ...patch } : p
      ),
    }));
  };

  const handleSelectPresetTab = (presetId: string) => {
    setExcuseStore((prev) => ({ ...prev, activePresetId: presetId }));
  };

  const handleAddPreset = () => {
    if (excuseStore.presets.length >= MAX_EXCUSE_PRESETS) {
      Alert.alert(
        'Limit szablonów',
        `Możesz utworzyć maksymalnie ${MAX_EXCUSE_PRESETS} szablonów usprawiedliwień.`
      );
      return;
    }
    const nextNumber = excuseStore.presets.length + 1;
    const newPreset: ExcusePreset = {
      id: `preset-${Date.now()}`,
      name: `Szablon ${nextNumber}`,
      subject: activePreset.subject || 'Usprawiedliwienie',
      introText:
        activePreset.introText ||
        DEFAULT_EXCUSE_PRESETS[0].introText,
      reasonText: '',
    };
    const updated: ExcusePresetsStore = {
      ...excuseStore,
      activePresetId: newPreset.id,
      presets: [...excuseStore.presets, newPreset],
    };
    setExcuseStore(updated);
    saveExcusePresetsStore(updated);
    setToastMessage(`Dodano „${newPreset.name}”`);
  };

  const handleDeleteActivePreset = () => {
    if (excuseStore.presets.length <= 1) return;
    Alert.alert(
      'Usuń szablon',
      `Czy chcesz usunąć szablon „${activePreset.name || 'Szablon'}”?`,
      [
        { text: 'Anuluj', style: 'cancel' },
        {
          text: 'Usuń',
          style: 'destructive',
          onPress: () => {
            const remaining = excuseStore.presets.filter((p) => p.id !== activePreset.id);
            const updated: ExcusePresetsStore = {
              ...excuseStore,
              activePresetId: remaining[0].id,
              presets: remaining,
            };
            setExcuseStore(updated);
            saveExcusePresetsStore(updated);
            setToastMessage('Usunięto szablon');
          },
        },
      ]
    );
  };

  const handleSaveExcusePresets = () => {
    const normalizedPresets = excuseStore.presets.map((p, idx) => ({
      ...p,
      name: p.name.trim() || `Szablon ${idx + 1}`,
      subject: p.subject.trim() || 'Usprawiedliwienie',
    }));
    const updated: ExcusePresetsStore = {
      ...excuseStore,
      presets: normalizedPresets,
    };
    setExcuseStore(updated);
    saveExcusePresetsStore(updated);
    setToastMessage('Zapisano szablony usprawiedliwień');
  };

  const handleResetExcusePresets = () => {
    Alert.alert(
      'Przywróć domyślne szablony',
      'Czy chcesz przywrócić domyślną listę szablonów usprawiedliwień?',
      [
        { text: 'Anuluj', style: 'cancel' },
        {
          text: 'Przywróć',
          style: 'destructive',
          onPress: () => {
            const resetStore: ExcusePresetsStore = {
              activePresetId: DEFAULT_EXCUSE_PRESETS[0].id,
              customEducatorName: '',
              customSignature: '',
              presets: DEFAULT_EXCUSE_PRESETS.map((p) => ({ ...p })),
            };
            setExcuseStore(resetStore);
            saveExcusePresetsStore(resetStore);
            setToastMessage('Przywrócono domyślne szablony');
          },
        },
      ]
    );
  };

  const handleChangeUpdateChannel = async (channel: UpdateChannel) => {
    const isRunningBeta = APP_VERSION.includes('-');
    if (channel === updateChannel && !(channel === 'stable' && isRunningBeta)) {
      return;
    }
    setUpdateChannel(channel);
    saveUpdateChannel(channel);
    setCheckingUpdate(true);
    try {
      if (channel === 'beta') {
        setToastMessage('Kanał aktualizacji: Beta (nowe funkcje testowe)');
        const res = await checkForAppUpdate({ channelOverride: 'beta' });
        if (res.updateAvailable) {
          setUpdateModalInfo(res);
        }
      } else {
        setToastMessage('Kanał aktualizacji: Stabilny');
        const res = await checkForAppUpdate({
          channelOverride: 'stable',
          allowDowngradeToStable: true,
        });
        if (res.updateAvailable) {
          setUpdateModalInfo(res);
        }
      }
    } catch {
      // Ignore network errors when switching channel
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleCheckForUpdates = async () => {
    setCheckingUpdate(true);
    try {
      const res = await checkForAppUpdate({
        channelOverride: updateChannel,
        allowDowngradeToStable: updateChannel === 'stable',
      });
      if (res.updateAvailable) {
        setUpdateModalInfo(res);
      } else {
        setToastMessage(
          `Masz najnowszą wersję aplikacji (${formatVersionTag(res.currentVersion)})`
        );
      }
    } catch {
      Alert.alert(
        'Błąd sprawdzania aktualizacji',
        'Nie udało się połączyć z GitHub Releases. Sprawdź połączenie z internetem.'
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handlePreviewUpdateModal = () => {
    if (__DEV__) {
      setUpdateModalInfo(getMockPreviewUpdate(updateChannel));
    }
  };

  const handleChooseDownloadFolder = async () => {
    try {
      const pickedDir = await Directory.pickDirectoryAsync();
      saveDownloadFolderUri(pickedDir.uri);
      setDownloadFolderUri(pickedDir.uri);
      setToastMessage(`Zmieniono folder: ${formatDownloadFolderLabel(pickedDir.uri)}`);
    } catch (err: any) {
      const msg = String(err?.message || '');
      if (!/cancel/i.test(msg)) {
        Alert.alert('Błąd', 'Nie udało się wybrać folderu pobierania.');
      }
    }
  };

  const handleResetDownloadFolder = () => {
    saveDownloadFolderUri(null);
    setDownloadFolderUri(null);
    setToastMessage('Przywrócono pytanie o folder przy pobraniu');
  };

  const persistSyncSettings = async (next: SyncSettings) => {
    setSyncSettings(next);
    setCustomIntervalText(String(next.intervalMinutes));
    const saved = await saveSyncSettings(next);
    setSyncSettings(saved);
    setCustomIntervalText(String(saved.intervalMinutes));
  };

  const handleRequestOrOpenNotifPermission = async () => {
    if (notifPermission === 'denied') {
      await Linking.openSettings().catch(() => {});
      return;
    }
    const granted = await requestNotificationPermissions();
    const updatedStatus = await getNotificationPermissionStatus();
    setNotifPermission(updatedStatus);
    if (granted) {
      setToastMessage('Włączono powiadomienia systemowe');
    } else if (updatedStatus === 'denied') {
      await Linking.openSettings().catch(() => {});
    }
  };

  const handleToggleSync = async (enabled: boolean) => {
    if (enabled && !isExpoGo && Platform.OS !== 'web') {
      const granted = await requestNotificationPermissions();
      const updatedStatus = await getNotificationPermissionStatus();
      setNotifPermission(updatedStatus);
      if (!granted) {
        Alert.alert(
          'Brak uprawnień',
          'Włącz powiadomienia dla Ligmusa w ustawieniach telefonu.',
          [
            { text: 'Anuluj', style: 'cancel' },
            { text: 'Ustawienia', onPress: () => void Linking.openSettings() },
          ]
        );
        return;
      }
    }
    await persistSyncSettings({ ...syncSettings, enabled });
  };

  const handleChangeInterval = async (intervalMinutes: number) => {
    setIntervalMinHint(false);
    await persistSyncSettings({
      ...syncSettings,
      intervalMinutes: clampSyncInterval(intervalMinutes),
    });
  };

  const handleCustomIntervalCommit = async () => {
    const parsed = parseInt(customIntervalText.replace(/[^0-9]/g, ''), 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setCustomIntervalText(String(syncSettings.intervalMinutes));
      setIntervalMinHint(false);
      return;
    }
    const wasBelowMin = parsed < MIN_SYNC_INTERVAL_MINUTES;
    setIntervalMinHint(wasBelowMin);
    const clamped = clampSyncInterval(parsed);
    await persistSyncSettings({ ...syncSettings, intervalMinutes: clamped });
    if (wasBelowMin) {
      setToastMessage(`Minimalny interwał systemu to ${MIN_SYNC_INTERVAL_MINUTES} min`);
    }
  };

  const handleToggleQuietHours = async (quietHoursEnabled: boolean) => {
    await persistSyncSettings({ ...syncSettings, quietHoursEnabled });
  };

  const handleTogglePauseWeekends = async (pauseWeekends: boolean) => {
    await persistSyncSettings({ ...syncSettings, pauseWeekends });
  };

  const handleToggleCategory = async (key: keyof SyncCategoryPrefs) => {
    await persistSyncSettings({
      ...syncSettings,
      categories: {
        ...syncSettings.categories,
        [key]: !syncSettings.categories[key],
      },
    });
  };

  const openQuietTimePicker = (target: 'start' | 'end') => {
    const h = target === 'start' ? syncSettings.quietStartHour : syncSettings.quietEndHour;
    const m = target === 'start' ? syncSettings.quietStartMinute : syncSettings.quietEndMinute;
    setPickerHour(h);
    setPickerMinute(m);
    setPickerHourText(String(h).padStart(2, '0'));
    setPickerMinuteText(String(m).padStart(2, '0'));
    setTimePickerTarget(target);
  };

  const stepPickerHour = (delta: number) => {
    const next = (pickerHour + delta + 24) % 24;
    setPickerHour(next);
    setPickerHourText(String(next).padStart(2, '0'));
  };

  const stepPickerMinute = (delta: number) => {
    const next = (pickerMinute + delta + 60) % 60;
    setPickerMinute(next);
    setPickerMinuteText(String(next).padStart(2, '0'));
  };

  const commitPickerHourText = () => {
    const parsed = parseInt(pickerHourText, 10);
    const clamped = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 23) : pickerHour;
    setPickerHour(clamped);
    setPickerHourText(String(clamped).padStart(2, '0'));
    return clamped;
  };

  const commitPickerMinuteText = () => {
    const parsed = parseInt(pickerMinuteText, 10);
    const clamped = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), 59) : pickerMinute;
    setPickerMinute(clamped);
    setPickerMinuteText(String(clamped).padStart(2, '0'));
    return clamped;
  };

  const handleSaveQuietTime = async () => {
    if (!timePickerTarget) return;
    const finalHour = commitPickerHourText();
    const finalMinute = commitPickerMinuteText();
    const patch =
      timePickerTarget === 'start'
        ? { quietStartHour: finalHour, quietStartMinute: finalMinute }
        : { quietEndHour: finalHour, quietEndMinute: finalMinute };
    setTimePickerTarget(null);
    await persistSyncSettings({ ...syncSettings, ...patch });
  };

  const handleSendTestNotification = async () => {
    if (testingNotif) return;
    setTestingNotif(true);
    try {
      const res = await sendTestNotificationAsync();
      const updatedStatus = await getNotificationPermissionStatus();
      setNotifPermission(updatedStatus);
      if (res.ok) {
        setToastMessage('Wysłano testowe powiadomienie');
      } else {
        setToastMessage(res.error || 'Nie udało się wysłać powiadomienia');
      }
    } finally {
      setTestingNotif(false);
    }
  };

  const handleRunManualSync = async () => {
    if (runningManualSync) return;
    setRunningManualSync(true);
    try {
      const res = await runManualBackgroundSyncTestAsync();
      setToastMessage(res.message);
    } finally {
      setRunningManualSync(false);
    }
  };

  const handleClearCache = () => {
    Alert.alert(
      'Wyczyść pamięć podręczną',
      'Zapisane oceny, plan lekcji, frekwencja i wiadomości zostaną pobrane na nowo z Librusa. Twoje logowanie oraz szablony pozostaną bez zmian.',
      [
        { text: 'Anuluj', style: 'cancel' },
        {
          text: 'Wyczyść i synchronizuj',
          style: 'destructive',
          onPress: async () => {
            setClearingCache(true);
            try {
              await clearLocalCacheAndRefresh();
              setToastMessage('Wyczyszczono pamięć podręczną i pobrano świeże dane');
            } finally {
              setClearingCache(false);
            }
          },
        },
      ]
    );
  };

  const handleLogout = () => {
    Alert.alert(
      'Wylogowanie',
      'Czy na pewno chcesz się wylogować ze swojego konta Librus?',
      [
        { text: 'Anuluj', style: 'cancel' },
        {
          text: 'Wyloguj',
          style: 'destructive',
          onPress: async () => {
            await logout();
            router.replace('/login' as any);
          },
        },
      ]
    );
  };

  const handlePickCustomGradeSound = async (tier: GradeSoundTier) => {
    const res = await pickCustomGradeSoundAsync(tier);
    if (res.canceled) return;
    if (res.ok) {
      setToastMessage(`Ustawiono dźwięk dla oceny ${tier}: ${res.name}`);
    } else if (res.error) {
      Alert.alert('Błąd importu dźwięku', res.error);
    }
  };

  const handleResetCustomGradeSound = (tier: GradeSoundTier) => {
    resetCustomGradeSound(tier);
    setToastMessage(`Przywrócono domyślny dźwięk dla oceny ${tier}`);
  };

  const handleOpenPreviewCase = (tier?: GradeSoundTier) => {
    stopPreviewGradeSound();
    setPreviewForcedTier(tier);
    setPreviewCaseItem(createMockPreviewGradeCase(tier));
  };

  const autoSignature = formatShortStudentSignature(student?.name);
  const schoolYearId = getCurrentSchoolYearId();
  const showBetaNotificationControls = __DEV__ || APP_VERSION.includes('-');

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={[styles.header, isWideScreen && styles.headerWide]}>
        <Text style={styles.headerTitle}>Ustawienia</Text>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.container,
          isWideScreen && styles.containerWide,
          { paddingBottom: Math.max(effectiveBottomInset + 28, 44) },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        {/* Profile Card */}
        <View style={styles.card}>
          <View style={styles.avatarRow}>
            <View style={styles.avatarCircle}>
              <Text style={styles.avatarLetter}>
                {student?.name ? student.name[0] : 'U'}
              </Text>
            </View>
            <View style={styles.profileInfo}>
              <View style={styles.profileTopLine}>
                <Text style={styles.studentName} numberOfLines={1}>
                  {student?.name || 'Uczeń'}
                </Text>
                <View style={styles.schoolYearBadge}>
                  <Text style={styles.schoolYearBadgeText}>{schoolYearId}</Text>
                </View>
              </View>
              <Text style={styles.studentClass} numberOfLines={1}>
                {student?.classGroup || 'Konto Librus'}
              </Text>
              {student?.educator ? (
                <Text style={styles.studentEducator} numberOfLines={1}>
                  Wych. {student.educator}
                </Text>
              ) : null}
            </View>
          </View>

          <View style={styles.divider} />

          <TouchableOpacity
            style={styles.actionRow}
            activeOpacity={0.8}
            onPress={openCredentialsModal}
            onLongPress={
              __DEV__
                ? () => {
                    void librusClient.simulateAuthInvalidForDev();
                  }
                : undefined
            }
            delayLongPress={500}>
            <Ionicons
              name="key-outline"
              size={20}
              color={authInvalidState ? '#f59e0b' : '#38bdf8'}
            />
            <View style={{ flex: 1 }}>
              <Text
                style={[
                  styles.actionTitle,
                  authInvalidState && { color: '#fcd34d' },
                ]}>
                {authInvalidState
                  ? 'Wymagana aktualizacja hasła'
                  : 'Zmień zapisane hasło Librus'}
              </Text>
              <Text style={styles.actionSubText} numberOfLines={1}>
                {authInvalidState
                  ? 'Zapisane hasło przestało działać — dotknij, aby wpisać nowe'
                  : savedLogin
                    ? `Konto: ${savedLogin} · bez utraty danych lokalnych`
                    : 'Zaktualizuj hasło po jego zmianie w Librusie'}
              </Text>
            </View>
            <Ionicons
              name="chevron-forward"
              size={18}
              color={authInvalidState ? '#f59e0b' : '#64748b'}
            />
          </TouchableOpacity>
        </View>

        {/* Excuse Presets Section */}
        <View style={styles.section}>
          <Text style={styles.sectionHeader}>Szablony usprawiedliwień</Text>

          <View style={[styles.card, { gap: 12 }]}>
            {/* Segmented Preset Bar (Sz1 | Sz2 | Sz3 | +) */}
            <View style={styles.presetBarContainer}>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.presetTabsScroll}>
                {excuseStore.presets.map((preset, idx) => {
                  const isSelected = preset.id === activePreset.id;
                  return (
                    <TouchableOpacity
                      key={preset.id}
                      activeOpacity={0.8}
                      onPress={() => handleSelectPresetTab(preset.id)}
                      style={[
                        styles.presetTab,
                        isSelected && styles.presetTabActive,
                      ]}>
                      <Text
                        style={[
                          styles.presetTabText,
                          isSelected && styles.presetTabTextActive,
                        ]}
                        numberOfLines={1}>
                        {preset.name.trim() || `Sz${idx + 1}`}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
                {excuseStore.presets.length < MAX_EXCUSE_PRESETS && (
                  <TouchableOpacity
                    activeOpacity={0.8}
                    onPress={handleAddPreset}
                    style={styles.presetAddBtn}>
                    <Ionicons name="add" size={16} color="#38bdf8" />
                    <Text style={styles.presetAddBtnText}>Dodaj</Text>
                  </TouchableOpacity>
                )}
              </ScrollView>
            </View>

            {/* Preset Name & Delete */}
            <View style={styles.inputGroup}>
              <View style={styles.labelRow}>
                <Text style={styles.inputLabel}>Nazwa szablonu</Text>
                {excuseStore.presets.length > 1 && (
                  <TouchableOpacity
                    onPress={handleDeleteActivePreset}
                    hitSlop={8}
                    style={styles.deletePresetBtn}>
                    <Ionicons name="trash-outline" size={13} color="#ef4444" />
                    <Text style={styles.deletePresetText}>Usuń szablon</Text>
                  </TouchableOpacity>
                )}
              </View>
              <TextInput
                value={activePreset.name}
                onChangeText={(name) => updateActivePreset({ name })}
                placeholder="Np. Rodzinne, Choroba, Lekarz..."
                placeholderTextColor="#64748b"
                style={styles.textInput}
              />
            </View>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Temat wiadomości</Text>
              <TextInput
                value={activePreset.subject}
                onChangeText={(subject) => updateActivePreset({ subject })}
                placeholder="Usprawiedliwienie"
                placeholderTextColor="#64748b"
                style={styles.textInput}
              />
            </View>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Tekst powitania (przed listą dat)</Text>
              <TextInput
                value={activePreset.introText}
                onChangeText={(introText) => updateActivePreset({ introText })}
                multiline
                style={[styles.textInput, styles.textInputMultiline]}
              />
            </View>

            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Powód nieobecności (po liście dat)</Text>
              <TextInput
                value={activePreset.reasonText}
                onChangeText={(reasonText) => updateActivePreset({ reasonText })}
                placeholder="Np. Nieobecność była spowodowana ważnymi względami rodzinnymi."
                placeholderTextColor="#64748b"
                multiline
                style={[styles.textInput, styles.textInputMultiline]}
              />
            </View>

            {/* Collapsible Educator & Signature Overrides */}
            <TouchableOpacity
              activeOpacity={0.8}
              onPress={() => setShowExcuseAdvanced((prev) => !prev)}
              style={styles.advancedToggleRow}>
              <Text style={styles.advancedToggleText}>
                Nadpisz wychowawcę lub podpis (opcjonalnie)
              </Text>
              <Ionicons
                name={showExcuseAdvanced ? 'chevron-up' : 'chevron-down'}
                size={16}
                color="#94a3b8"
              />
            </TouchableOpacity>

            {showExcuseAdvanced && (
              <View style={styles.advancedFieldsWrap}>
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Wychowawca klasy</Text>
                  <TextInput
                    value={excuseStore.customEducatorName}
                    onChangeText={(customEducatorName) =>
                      setExcuseStore((prev) => ({ ...prev, customEducatorName }))
                    }
                    placeholder={
                      student?.educator
                        ? `Domyślnie z Librusa: ${student.educator}`
                        : 'Domyślnie wykrywany z Librusa'
                    }
                    placeholderTextColor="#64748b"
                    style={styles.textInput}
                  />
                </View>

                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>Podpis pod wiadomością</Text>
                  <TextInput
                    value={excuseStore.customSignature}
                    onChangeText={(customSignature) =>
                      setExcuseStore((prev) => ({ ...prev, customSignature }))
                    }
                    placeholder={`Domyślnie z Librusa: ${autoSignature}`}
                    placeholderTextColor="#64748b"
                    style={styles.textInput}
                  />
                </View>
              </View>
            )}

            <View style={styles.templateButtonsRow}>
              <TouchableOpacity
                onPress={handleResetExcusePresets}
                style={styles.resetTemplateBtn}>
                <Text style={styles.resetTemplateBtnText}>Domyślne</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={handleSaveExcusePresets}
                style={styles.saveTemplateBtn}>
                <Ionicons name="checkmark-circle-outline" size={17} color="#ffffff" />
                <Text style={styles.saveTemplateBtnText}>Zapisz szablon</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* Notifications */}
        <View style={styles.section}>
          <Text style={styles.sectionHeader}>Powiadomienia</Text>

          {isExpoGo && (
            <View style={styles.expoGoBanner}>
              <Ionicons name="information-circle-outline" size={17} color="#38bdf8" />
              <Text style={styles.expoGoBannerDesc}>
                {Platform.OS === 'ios'
                  ? 'Tryb Expo Go — powiadomienia w tle działają w aplikacji IPA.'
                  : 'Tryb Expo Go — powiadomienia w tle działają w aplikacji APK.'}
              </Text>
            </View>
          )}

          {!isExpoGo &&
            Platform.OS !== 'web' &&
            (notifPermission === 'denied' || notifPermission === 'undetermined') && (
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={handleRequestOrOpenNotifPermission}
                style={styles.notifPermBanner}>
                <Ionicons name="notifications-off-outline" size={17} color="#fbbf24" />
                <Text style={styles.notifPermBannerText} numberOfLines={1}>
                  {notifPermission === 'denied'
                    ? 'Powiadomienia zablokowane w systemie'
                    : 'Wymagana zgoda na powiadomienia'}
                </Text>
                <View style={styles.notifPermActionPill}>
                  <Text style={styles.notifPermActionText}>
                    {notifPermission === 'denied' ? 'Ustawienia' : 'Włącz'}
                  </Text>
                </View>
              </TouchableOpacity>
            )}

          <View style={styles.card}>
            <View style={styles.switchRow}>
              <View style={styles.switchTextCol}>
                <Text style={styles.switchTitle}>Powiadomienia w tle</Text>
              </View>
              <Switch
                value={syncSettings.enabled}
                onValueChange={handleToggleSync}
                thumbColor={syncSettings.enabled ? '#38bdf8' : '#94a3b8'}
                trackColor={{ false: '#334155', true: '#38bdf840' }}
              />
            </View>

            {syncSettings.enabled && (
              <>
                <View style={styles.divider} />

                {/* Custom refresh interval */}
                <View style={styles.settingBlock}>
                  <View style={styles.notifLabelRow}>
                    <Text style={styles.settingLabel}>Częstotliwość</Text>
                    <View style={styles.customIntervalBox}>
                      <TextInput
                        value={customIntervalText}
                        onChangeText={(txt) =>
                          setCustomIntervalText(txt.replace(/[^0-9]/g, '').slice(0, 4))
                        }
                        onEndEditing={handleCustomIntervalCommit}
                        onSubmitEditing={handleCustomIntervalCommit}
                        keyboardType="number-pad"
                        returnKeyType="done"
                        maxLength={4}
                        style={styles.customIntervalInput}
                        accessibilityLabel="Własny interwał w minutach"
                      />
                      <Text style={styles.customIntervalUnit}>min</Text>
                    </View>
                  </View>

                  <View style={styles.intervalOptionsRow}>
                    {[
                      { label: '15 min', val: 15 },
                      { label: '30 min', val: 30 },
                      { label: '1 godz.', val: 60 },
                      { label: '2 godz.', val: 120 },
                    ].map((opt) => (
                      <TouchableOpacity
                        key={opt.val}
                        activeOpacity={0.8}
                        style={[
                          styles.intervalChip,
                          syncSettings.intervalMinutes === opt.val &&
                            styles.intervalChipActive,
                        ]}
                        onPress={() => handleChangeInterval(opt.val)}>
                        <Text
                          style={[
                            styles.intervalChipText,
                            syncSettings.intervalMinutes === opt.val &&
                              styles.intervalChipTextActive,
                          ]}>
                          {opt.label}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>

                  {intervalMinHint && (
                    <Text style={styles.intervalHintText}>
                      Min. {MIN_SYNC_INTERVAL_MINUTES} min (limit systemu Android / iOS)
                    </Text>
                  )}
                </View>

                <View style={styles.divider} />

                {/* Custom Quiet Hours */}
                <View style={styles.settingBlock}>
                  <View style={styles.switchRow}>
                    <View style={styles.switchTextCol}>
                      <Text style={styles.switchTitle}>Godziny ciszy</Text>
                      <Text style={styles.switchDesc}>
                        Brak odświeżania w wybranym przedziale
                      </Text>
                    </View>
                    <Switch
                      value={syncSettings.quietHoursEnabled}
                      onValueChange={handleToggleQuietHours}
                      thumbColor={syncSettings.quietHoursEnabled ? '#38bdf8' : '#94a3b8'}
                      trackColor={{ false: '#334155', true: '#38bdf840' }}
                    />
                  </View>

                  {syncSettings.quietHoursEnabled && (
                    <View style={styles.quietTimeRow}>
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => openQuietTimePicker('start')}
                        style={styles.quietTimePill}>
                        <Text style={styles.quietTimePillLabel}>Od</Text>
                        <Text style={styles.quietTimePillValue}>
                          {formatClockTime(
                            syncSettings.quietStartHour,
                            syncSettings.quietStartMinute
                          )}
                        </Text>
                      </TouchableOpacity>

                      <Ionicons name="arrow-forward" size={16} color="#64748b" />

                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => openQuietTimePicker('end')}
                        style={styles.quietTimePill}>
                        <Text style={styles.quietTimePillLabel}>Do</Text>
                        <Text style={styles.quietTimePillValue}>
                          {formatClockTime(
                            syncSettings.quietEndHour,
                            syncSettings.quietEndMinute
                          )}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  )}

                  <View style={styles.compactSwitchRow}>
                    <View style={styles.compactSwitchLeft}>
                      <Text style={styles.compactSwitchLabel}>Pauza w weekendy</Text>
                      <Text style={styles.compactSwitchSub}>Sob–Nd</Text>
                    </View>
                    <Switch
                      value={syncSettings.pauseWeekends}
                      onValueChange={handleTogglePauseWeekends}
                      thumbColor={syncSettings.pauseWeekends ? '#38bdf8' : '#94a3b8'}
                      trackColor={{ false: '#334155', true: '#38bdf840' }}
                    />
                  </View>
                </View>

                <View style={styles.divider} />

                {/* Per-Category Toggles */}
                <View style={styles.settingBlock}>
                  <Text style={styles.settingLabel}>Zakres</Text>
                  <View style={styles.categoryPillsGrid}>
                    {(
                      [
                        { key: 'messages', label: 'Wiadomości', icon: 'mail-outline' },
                        { key: 'grades', label: 'Oceny', icon: 'ribbon-outline' },
                        { key: 'timetable', label: 'Plan lekcji', icon: 'calendar-outline' },
                        { key: 'attendance', label: 'Frekwencja', icon: 'checkmark-circle-outline' },
                      ] as const
                    ).map((cat) => {
                      const active = syncSettings.categories[cat.key];
                      return (
                        <TouchableOpacity
                          key={cat.key}
                          activeOpacity={0.8}
                          onPress={() => handleToggleCategory(cat.key)}
                          style={[
                            styles.categoryPill,
                            active && styles.categoryPillActive,
                          ]}>
                          <Ionicons
                            name={cat.icon}
                            size={15}
                            color={active ? '#38bdf8' : '#64748b'}
                          />
                          <Text
                            style={[
                              styles.categoryPillText,
                              active && styles.categoryPillTextActive,
                            ]}
                            numberOfLines={1}>
                            {cat.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>

                {showBetaNotificationControls && (
                  <>
                    <View style={styles.divider} />

                    {/* Quick Test & Sync Controls (Beta / Dev only) */}
                    <View style={styles.notifActionsRow}>
                      <TouchableOpacity
                        activeOpacity={0.82}
                        onPress={handleSendTestNotification}
                        disabled={testingNotif}
                        style={styles.notifActionBtn}>
                        {testingNotif ? (
                          <ActivityIndicator size="small" color="#38bdf8" />
                        ) : (
                          <Ionicons name="notifications-outline" size={15} color="#38bdf8" />
                        )}
                        <Text style={styles.notifActionBtnText}>Testuj</Text>
                      </TouchableOpacity>

                      <TouchableOpacity
                        activeOpacity={0.82}
                        onPress={handleRunManualSync}
                        disabled={runningManualSync}
                        style={styles.notifActionBtn}>
                        {runningManualSync ? (
                          <ActivityIndicator size="small" color="#38bdf8" />
                        ) : (
                          <Ionicons name="sync-outline" size={15} color="#38bdf8" />
                        )}
                        <Text style={styles.notifActionBtnText}>Sprawdź teraz</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                )}
              </>
            )}
          </View>
        </View>

        {/* ohnePixel mod (CS:GO Grade Case Opening) */}
        <View style={styles.section}>
          <Text style={styles.sectionHeader}>ohnePixel mod</Text>
          <View style={styles.card}>
            <View style={styles.switchRow}>
              <View style={styles.switchTextCol}>
                <View style={styles.ohneTitleRow}>
                  <Ionicons name="sparkles" size={16} color="#fbbf24" />
                  <Text style={styles.switchTitle}>ohnePixel mod</Text>
                </View>
                <Text style={styles.switchDesc}>
                  Nowe oceny liczbowe otwierają się w animacji skrzynki CS:GO. Ukrywa ocenę w
                  powiadomieniach i aplikacji aż do otwarcia.
                </Text>
              </View>
              <Switch
                value={ohnePixelSettings.enabled}
                onValueChange={(val) => {
                  updateOhnePixelSettings({ enabled: val });
                  setToastMessage(
                    val
                      ? 'Włączono ohnePixel mod'
                      : 'Wyłączono ohnePixel mod — przywrócono standardowy widok ocen'
                  );
                }}
                trackColor={{ false: '#334155', true: '#d97706' }}
                thumbColor={ohnePixelSettings.enabled ? '#fde68a' : '#94a3b8'}
              />
            </View>

            {ohnePixelSettings.enabled && (
              <>
                <View style={styles.divider} />

                <View style={styles.switchRow}>
                  <View style={styles.switchTextCol}>
                    <Text style={styles.switchTitle}>Dźwięki skrzynki</Text>
                    <Text style={styles.switchDesc}>
                      Kliknięcia ruletki i efekty dla ocen 1–6 (respektuje tryb cichy telefonu)
                    </Text>
                  </View>
                  <Switch
                    value={ohnePixelSettings.soundEnabled}
                    onValueChange={(val) => {
                      if (!val) stopPreviewGradeSound();
                      updateOhnePixelSettings({ soundEnabled: val });
                    }}
                    trackColor={{ false: '#334155', true: '#0284c7' }}
                    thumbColor={ohnePixelSettings.soundEnabled ? '#38bdf8' : '#94a3b8'}
                  />
                </View>

                <View style={styles.divider} />

                <View style={styles.switchRow}>
                  <View style={styles.switchTextCol}>
                    <Text style={styles.switchTitle}>Wibracje (haptics)</Text>
                    <Text style={styles.switchDesc}>
                      Wyczuwalne kliknięcia przy mijaniu ocen oraz wibracja przy odkryciu
                    </Text>
                  </View>
                  <Switch
                    value={ohnePixelSettings.hapticsEnabled}
                    onValueChange={(val) => {
                      updateOhnePixelSettings({ hapticsEnabled: val });
                    }}
                    trackColor={{ false: '#334155', true: '#0284c7' }}
                    thumbColor={ohnePixelSettings.hapticsEnabled ? '#38bdf8' : '#94a3b8'}
                  />
                </View>

                <View style={styles.divider} />

                <TouchableOpacity
                  activeOpacity={0.78}
                  onPress={() => setShowOhnePixelSounds((prev) => !prev)}
                  style={styles.actionRow}>
                  <Ionicons name="musical-notes-outline" size={19} color="#fbbf24" />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.actionTitle}>Dźwięki ocen (1–6)</Text>
                    <Text style={styles.actionSubText}>
                      {Object.keys(ohnePixelSettings.customSounds).length > 0
                        ? `Własne klipy: ${Object.keys(ohnePixelSettings.customSounds).length} z 6`
                        : 'Domyślne dźwięki — dotknij, aby podmienić własnymi plikami .mp3 / .wav'}
                    </Text>
                  </View>
                  <Ionicons
                    name={showOhnePixelSounds ? 'chevron-up' : 'chevron-down'}
                    size={18}
                    color="#94a3b8"
                  />
                </TouchableOpacity>

                {showOhnePixelSounds && (
                  <View style={styles.soundSlotsList}>
                    {GRADE_SOUND_TIERS.map((tier) => {
                      const meta = getGradeCaseTierMeta(String(tier));
                      const custom = ohnePixelSettings.customSounds[tier];
                      return (
                        <View key={tier} style={styles.soundSlotRow}>
                          <View
                            style={[
                              styles.soundSlotBadge,
                              {
                                backgroundColor: meta.bgTint,
                                borderColor: `${meta.accent}77`,
                              },
                            ]}>
                            <Text style={[styles.soundSlotBadgeText, { color: meta.accent }]}>
                              {tier === 6 ? '6★' : String(tier)}
                            </Text>
                          </View>

                          <View style={{ flex: 1 }}>
                            <Text style={styles.soundSlotTitle}>Ocena {tier}</Text>
                            <Text style={styles.soundSlotSub} numberOfLines={1}>
                              {custom ? custom.name : DEFAULT_GRADE_SOUND_LABELS[tier]}
                            </Text>
                          </View>

                          <View style={styles.soundSlotActions}>
                            <TouchableOpacity
                              activeOpacity={0.78}
                              onPress={() => void previewGradeSoundAsync(tier)}
                              style={styles.soundSlotBtn}
                              accessibilityLabel={`Odtwórz dźwięk dla oceny ${tier}`}>
                              <Ionicons name="play" size={14} color="#38bdf8" />
                            </TouchableOpacity>

                            <TouchableOpacity
                              activeOpacity={0.78}
                              onPress={() => void handlePickCustomGradeSound(tier)}
                              style={styles.soundSlotBtn}
                              accessibilityLabel={`Wybierz własny dźwięk dla oceny ${tier}`}>
                              <Ionicons name="folder-open-outline" size={14} color="#fbbf24" />
                            </TouchableOpacity>

                            {custom && (
                              <TouchableOpacity
                                activeOpacity={0.78}
                                onPress={() => handleResetCustomGradeSound(tier)}
                                style={styles.soundSlotBtn}
                                accessibilityLabel={`Przywróć domyślny dźwięk dla oceny ${tier}`}>
                                <Ionicons name="refresh-outline" size={14} color="#94a3b8" />
                              </TouchableOpacity>
                            )}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                )}

                {showBetaNotificationControls && (
                  <>
                    <View style={styles.divider} />
                    <View style={styles.ohneTestBlock}>
                      <View style={styles.ohneTestHeader}>
                        <Ionicons name="flask-outline" size={15} color="#fbbf24" />
                        <Text style={styles.ohneTestTitle}>
                          Przetestuj skrzynkę (podgląd Beta)
                        </Text>
                      </View>
                      <View style={styles.ohneTestChipsRow}>
                        <TouchableOpacity
                          activeOpacity={0.8}
                          onPress={() => handleOpenPreviewCase(undefined)}
                          style={[styles.ohneTestChip, styles.ohneTestChipRandom]}>
                          <Ionicons name="shuffle" size={13} color="#fbbf24" />
                          <Text style={styles.ohneTestChipRandomText}>Losowa</Text>
                        </TouchableOpacity>

                        {GRADE_SOUND_TIERS.map((tier) => {
                          const meta = getGradeCaseTierMeta(String(tier));
                          return (
                            <TouchableOpacity
                              key={`preview-${tier}`}
                              activeOpacity={0.8}
                              onPress={() => handleOpenPreviewCase(tier)}
                              style={[
                                styles.ohneTestChip,
                                {
                                  borderColor: `${meta.accent}66`,
                                  backgroundColor: meta.bgTint,
                                },
                              ]}>
                              <Text style={[styles.ohneTestChipText, { color: meta.accent }]}>
                                {tier === 6 ? '6★' : String(tier)}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  </>
                )}
              </>
            )}
          </View>
        </View>

        {/* Hidden Terminarz Events & Rules */}
        <View style={styles.section}>
          <View style={styles.sectionHeaderRow}>
            <Text style={styles.sectionHeader}>Ukryte wydarzenia z terminarza</Text>
            {hiddenTerminarzStore.rules.length +
              hiddenTerminarzStore.hiddenEventsMeta.length >
              1 && (
              <TouchableOpacity
                activeOpacity={0.75}
                onPress={() => {
                  clearAllHiddenTerminarz();
                  setToastMessage('Przywrócono wszystkie ukryte wydarzenia');
                }}>
                <Text style={styles.restoreAllLinkText}>Przywróć wszystkie</Text>
              </TouchableOpacity>
            )}
          </View>

          <View style={styles.card}>
            {hiddenTerminarzStore.rules.length === 0 &&
            hiddenTerminarzStore.hiddenEventIds.length === 0 ? (
              <View style={styles.actionRow}>
                <Ionicons name="eye-outline" size={20} color="#64748b" />
                <View style={{ flex: 1 }}>
                  <Text style={styles.actionTitle}>Brak ukrytych wydarzeń</Text>
                  <Text style={styles.actionSubText}>
                    Otwórz wydarzenie w planie lekcji (lub przytrzymaj kafelek) i wybierz „Ukryj”.
                  </Text>
                </View>
              </View>
            ) : (
              <View style={styles.hiddenItemsList}>
                {hiddenTerminarzStore.rules.map((rule, idx) => (
                  <React.Fragment key={rule.id}>
                    {idx > 0 && <View style={styles.divider} />}
                    <View style={styles.actionRow}>
                      <Ionicons name="eye-off-outline" size={19} color="#38bdf8" />
                      <View style={{ flex: 1 }}>
                        <Text style={styles.actionTitle} numberOfLines={1}>
                          {rule.displayType}
                          {rule.subjectLabel ? ` · ${rule.subjectLabel}` : ''}
                        </Text>
                        <Text style={styles.actionSubText} numberOfLines={1}>
                          Zawsze ukryte
                          {rule.teacher ? ` · ${rule.teacher}` : ''}
                        </Text>
                      </View>
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => {
                          restoreHiddenTerminarzRule(rule.id);
                          setToastMessage('Przywrócono wydarzenia do planu');
                        }}
                        style={styles.inlineResetPill}>
                        <Text style={styles.inlineResetPillText}>Przywróć</Text>
                      </TouchableOpacity>
                    </View>
                  </React.Fragment>
                ))}

                {hiddenTerminarzStore.hiddenEventIds.map((eventId, idx) => {
                  const meta = hiddenTerminarzStore.hiddenEventsMeta.find(
                    (m) => m.id === eventId
                  );
                  const showDivider =
                    idx > 0 || hiddenTerminarzStore.rules.length > 0;
                  return (
                    <React.Fragment key={eventId}>
                      {showDivider && <View style={styles.divider} />}
                      <View style={styles.actionRow}>
                        <Ionicons
                          name="calendar-outline"
                          size={19}
                          color="#94a3b8"
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.actionTitle} numberOfLines={1}>
                            {meta?.displayType || 'Ukryte wydarzenie'}
                            {meta?.subject ? ` · ${meta.subject}` : ''}
                          </Text>
                          <Text style={styles.actionSubText} numberOfLines={1}>
                            Tylko termin {meta?.date || eventId}
                            {meta?.teacher ? ` · ${meta.teacher}` : ''}
                          </Text>
                        </View>
                        <TouchableOpacity
                          activeOpacity={0.8}
                          onPress={() => {
                            restoreHiddenTerminarzEvent(eventId);
                            setToastMessage('Przywrócono wydarzenie');
                          }}
                          style={styles.inlineResetPill}>
                          <Text style={styles.inlineResetPillText}>Przywróć</Text>
                        </TouchableOpacity>
                      </View>
                    </React.Fragment>
                  );
                })}
              </View>
            )}
          </View>
        </View>

        {/* Data & Files (Merged Download Folder + Cache) */}
        <View style={styles.section}>
          <Text style={styles.sectionHeader}>Dane i pliki</Text>

          <View style={styles.card}>
            {Platform.OS === 'android' && (
              <>
                <View style={styles.actionRow}>
                  <TouchableOpacity
                    style={styles.folderMainTap}
                    activeOpacity={0.8}
                    onPress={handleChooseDownloadFolder}>
                    <Ionicons name="folder-open-outline" size={20} color="#38bdf8" />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.actionTitle}>Folder zapisu załączników</Text>
                      <Text style={styles.actionSubText} numberOfLines={1}>
                        {formatDownloadFolderLabel(downloadFolderUri)}
                      </Text>
                    </View>
                  </TouchableOpacity>
                  {downloadFolderUri ? (
                    <TouchableOpacity
                      onPress={handleResetDownloadFolder}
                      style={styles.inlineResetPill}>
                      <Text style={styles.inlineResetPillText}>Resetuj</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity onPress={handleChooseDownloadFolder} hitSlop={8}>
                      <Ionicons name="chevron-forward" size={18} color="#64748b" />
                    </TouchableOpacity>
                  )}
                </View>

                <View style={styles.divider} />
              </>
            )}

            <TouchableOpacity
              style={styles.actionRow}
              disabled={clearingCache}
              onPress={handleClearCache}>
              {clearingCache ? (
                <ActivityIndicator size="small" color="#f59e0b" />
              ) : (
                <Ionicons name="trash-outline" size={20} color="#f59e0b" />
              )}
              <View style={{ flex: 1 }}>
                <Text style={styles.actionTitle}>
                  {clearingCache
                    ? 'Synchronizowanie danych...'
                    : 'Wyczyść pamięć podręczną'}
                </Text>
                <Text style={styles.actionSubText}>
                  Pobiera od nowa plan, oceny i wiadomości z Librusa
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color="#64748b" />
            </TouchableOpacity>
          </View>
        </View>

        {/* App Info & Updates */}
        <View style={styles.section}>
          <Text style={styles.sectionHeader}>O aplikacji Ligmus</Text>

          <View style={styles.card}>
            <View style={styles.infoRow}>
              <Text style={styles.infoLabel}>Wersja</Text>
              <View style={styles.versionValueRow}>
                <Text style={styles.infoValue}>{formatVersionTag(APP_VERSION)}</Text>
                {APP_VERSION.includes('-') && (
                  <View style={styles.versionBetaBadge}>
                    <Text style={styles.versionBetaBadgeText}>BETA</Text>
                  </View>
                )}
              </View>
            </View>

            <View style={styles.divider} />

            <View style={styles.settingBlock}>
              <Text style={styles.settingLabel}>Kanał aktualizacji</Text>
              <View style={styles.intervalOptionsRow}>
                {(
                  [
                    { label: 'Stabilny', val: 'stable' as UpdateChannel },
                    { label: 'Beta', val: 'beta' as UpdateChannel },
                  ]
                ).map((opt) => {
                  const isActive = updateChannel === opt.val;
                  return (
                    <TouchableOpacity
                      key={opt.val}
                      style={[
                        styles.intervalChip,
                        isActive &&
                          (opt.val === 'beta'
                            ? styles.betaChannelChipActive
                            : styles.intervalChipActive),
                      ]}
                      onPress={() => handleChangeUpdateChannel(opt.val)}>
                      <Text
                        style={[
                          styles.intervalChipText,
                          isActive &&
                            (opt.val === 'beta'
                              ? styles.betaChannelChipTextActive
                              : styles.intervalChipTextActive),
                        ]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text style={styles.channelDescText}>
                {updateChannel === 'beta'
                  ? 'Wcześniejszy dostęp do nowych funkcji testowych (beta-updates) oraz wydań stabilnych.'
                  : 'Tylko sprawdzone wydania główne z gałęzi stabilnej (master).'}
              </Text>
            </View>

            <View style={styles.divider} />

            <View style={styles.switchRow}>
              <View style={styles.switchTextCol}>
                <Text style={styles.switchTitle}>Automatyczne aktualizacje</Text>
                <Text style={styles.switchDesc}>
                  Sprawdzaj dostępność nowych wersji automatycznie przy starcie aplikacji
                </Text>
              </View>
              <Switch
                value={autoUpdateEnabled}
                onValueChange={(val) => {
                  setAutoUpdateEnabled(val);
                  saveAutoUpdateEnabled(val);
                  setToastMessage(
                    val
                      ? 'Włączono automatyczne sprawdzanie aktualizacji'
                      : 'Wyłączono automatyczne sprawdzanie aktualizacji'
                  );
                }}
                thumbColor={autoUpdateEnabled ? '#38bdf8' : '#94a3b8'}
                trackColor={{ false: '#334155', true: '#38bdf840' }}
              />
            </View>

            <View style={styles.divider} />

            <TouchableOpacity
              style={styles.actionRow}
              disabled={checkingUpdate}
              onPress={handleCheckForUpdates}
              onLongPress={__DEV__ ? handlePreviewUpdateModal : undefined}
              delayLongPress={500}>
              {checkingUpdate ? (
                <ActivityIndicator size="small" color="#38bdf8" />
              ) : (
                <Ionicons name="cloud-download-outline" size={20} color="#38bdf8" />
              )}
              <Text style={styles.actionText}>Sprawdź aktualizacje</Text>
              <Ionicons name="chevron-forward" size={18} color="#64748b" />
            </TouchableOpacity>

            <View style={styles.divider} />

            <TouchableOpacity
              style={styles.actionRow}
              activeOpacity={0.8}
              onPress={() => {
                setDiagLogs(getDiagnosticLogs());
                setDiagModalVisible(true);
              }}>
              <Ionicons name="terminal-outline" size={20} color="#38bdf8" />
              <View style={{ flex: 1 }}>
                <Text style={styles.actionTitle}>Logi diagnostyczne</Text>
                <Text style={styles.actionSubText}>
                  Podgląd zdarzeń sieciowych, logowania OAuth i błędów
                </Text>
              </View>
              <View style={styles.diagCountBadge}>
                <Text style={styles.diagCountBadgeText}>{diagLogs.length}</Text>
              </View>
              <Ionicons name="chevron-forward" size={18} color="#64748b" />
            </TouchableOpacity>
          </View>
        </View>

        {/* Logout Button */}
        <TouchableOpacity style={styles.logoutButton} onPress={handleLogout}>
          <Ionicons name="log-out-outline" size={20} color="#ef4444" />
          <Text style={styles.logoutButtonText}>Wyloguj się z Librusa</Text>
        </TouchableOpacity>
      </ScrollView>

      <Modal
        visible={diagModalVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setDiagModalVisible(false)}>
        <View style={styles.diagModalBackdrop}>
          <View
            style={[
              styles.diagModalSheet,
              isWideScreen && styles.diagModalSheetWide,
              { paddingBottom: Math.max(insets.bottom + 16, 20) },
            ]}>
            <View style={styles.diagModalHeader}>
              <View style={styles.diagModalTitleRow}>
                <Ionicons name="terminal-outline" size={20} color="#38bdf8" />
                <Text style={styles.diagModalTitle}>Logi diagnostyczne</Text>
                <View style={styles.diagCountBadge}>
                  <Text style={styles.diagCountBadgeText}>{diagLogs.length}</Text>
                </View>
              </View>
              <TouchableOpacity
                onPress={() => setDiagModalVisible(false)}
                hitSlop={10}
                style={styles.diagModalCloseBtn}>
                <Ionicons name="close" size={22} color="#94a3b8" />
              </TouchableOpacity>
            </View>

            <View style={styles.diagToolbar}>
              <TouchableOpacity
                style={[
                  styles.diagCopyBtn,
                  copiedLogs && styles.diagCopyBtnSuccess,
                ]}
                activeOpacity={0.85}
                onPress={handleCopyDiagLogs}>
                <Ionicons
                  name={copiedLogs ? 'checkmark-circle-outline' : 'copy-outline'}
                  size={16}
                  color="#ffffff"
                />
                <Text style={styles.diagCopyBtnText}>
                  {copiedLogs ? 'Skopiowano!' : 'Kopiuj logi'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.diagClearBtn}
                activeOpacity={0.8}
                onPress={handleClearDiagLogs}>
                <Ionicons name="trash-outline" size={16} color="#f87171" />
                <Text style={styles.diagClearBtnText}>Wyczyść</Text>
              </TouchableOpacity>
            </View>

            <ScrollView
              style={styles.diagLogsScroll}
              contentContainerStyle={styles.diagLogsContent}
              showsVerticalScrollIndicator>
              {diagLogs.length === 0 ? (
                <View style={styles.diagEmptyState}>
                  <Ionicons name="document-text-outline" size={32} color="#475569" />
                  <Text style={styles.diagEmptyTitle}>Brak zapisanych logów</Text>
                  <Text style={styles.diagEmptyDesc}>
                    Zdarzenia logowania, zapytania sieciowe i błędy pojawią się tutaj automatycznie.
                  </Text>
                </View>
              ) : (
                diagLogs.map((entry) => {
                  const isError = entry.level === 'error';
                  const isWarn = entry.level === 'warn';
                  const badgeBg = isError
                    ? 'rgba(239, 68, 68, 0.18)'
                    : isWarn
                      ? 'rgba(245, 158, 11, 0.18)'
                      : 'rgba(56, 189, 248, 0.16)';
                  const badgeBorder = isError
                    ? 'rgba(239, 68, 68, 0.45)'
                    : isWarn
                      ? 'rgba(245, 158, 11, 0.45)'
                      : 'rgba(56, 189, 248, 0.4)';
                  const badgeColor = isError
                    ? '#f87171'
                    : isWarn
                      ? '#fbbf24'
                      : '#38bdf8';

                  return (
                    <View key={entry.id} style={styles.diagEntryCard}>
                      <View style={styles.diagEntryTopRow}>
                        <View
                          style={[
                            styles.diagLevelBadge,
                            {
                              backgroundColor: badgeBg,
                              borderColor: badgeBorder,
                            },
                          ]}>
                          <Text
                            style={[styles.diagLevelBadgeText, { color: badgeColor }]}>
                            {entry.level.toUpperCase()}
                          </Text>
                        </View>
                        <Text style={styles.diagEntryTag}>{entry.tag}</Text>
                        <Text style={styles.diagEntryTimestamp}>{entry.timestamp}</Text>
                      </View>
                      <Text style={styles.diagEntryMessage} selectable>
                        {entry.message}
                      </Text>
                      {entry.details ? (
                        <Text style={styles.diagEntryDetails} selectable>
                          {entry.details}
                        </Text>
                      ) : null}
                    </View>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Quiet Hours Time Picker Modal */}
      <Modal
        visible={timePickerTarget !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setTimePickerTarget(null)}>
        <View style={styles.timePickerOverlay}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => setTimePickerTarget(null)}
          />
          <View style={[styles.timePickerSheet, isWideScreen && styles.timePickerSheetWide]}>
            <View style={styles.timePickerHeader}>
              <Text style={styles.timePickerTitle}>
                {timePickerTarget === 'start' ? 'Cisza od' : 'Cisza do'}
              </Text>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => setTimePickerTarget(null)}
                style={styles.diagModalCloseBtn}>
                <Ionicons name="close" size={18} color="#94a3b8" />
              </TouchableOpacity>
            </View>

            <View style={styles.timePickerDisplayRow}>
              {/* Hour stepper & direct input */}
              <View style={styles.timeStepperCol}>
                <Text style={styles.timeColCaption}>Godzina</Text>
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => stepPickerHour(1)}
                  style={styles.timeStepBtn}>
                  <Ionicons name="chevron-up" size={20} color="#e2e8f0" />
                </TouchableOpacity>
                <TextInput
                  value={pickerHourText}
                  onChangeText={(txt) => setPickerHourText(txt.replace(/[^0-9]/g, '').slice(0, 2))}
                  onBlur={commitPickerHourText}
                  onEndEditing={commitPickerHourText}
                  keyboardType="number-pad"
                  maxLength={2}
                  selectTextOnFocus
                  style={styles.timeStepInput}
                  accessibilityLabel="Godzina"
                />
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => stepPickerHour(-1)}
                  style={styles.timeStepBtn}>
                  <Ionicons name="chevron-down" size={20} color="#e2e8f0" />
                </TouchableOpacity>
              </View>

              <Text style={styles.timePickerColon}>:</Text>

              {/* Minute stepper (5-min increments) & direct input */}
              <View style={styles.timeStepperCol}>
                <Text style={styles.timeColCaption}>Minuta</Text>
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => stepPickerMinute(5)}
                  style={styles.timeStepBtn}>
                  <Ionicons name="chevron-up" size={20} color="#e2e8f0" />
                </TouchableOpacity>
                <TextInput
                  value={pickerMinuteText}
                  onChangeText={(txt) => setPickerMinuteText(txt.replace(/[^0-9]/g, '').slice(0, 2))}
                  onBlur={commitPickerMinuteText}
                  onEndEditing={commitPickerMinuteText}
                  keyboardType="number-pad"
                  maxLength={2}
                  selectTextOnFocus
                  style={styles.timeStepInput}
                  accessibilityLabel="Minuta"
                />
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => stepPickerMinute(-5)}
                  style={styles.timeStepBtn}>
                  <Ionicons name="chevron-down" size={20} color="#e2e8f0" />
                </TouchableOpacity>
              </View>
            </View>

            <TouchableOpacity
              activeOpacity={0.85}
              onPress={handleSaveQuietTime}
              style={styles.timePickerSaveBtn}>
              <Text style={styles.timePickerSaveText}>Zapisz</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <GradeCaseModal
        visible={Boolean(previewCaseItem)}
        caseItem={previewCaseItem}
        onReplayPreview={() =>
          setPreviewCaseItem(createMockPreviewGradeCase(previewForcedTier))
        }
        onClose={() => setPreviewCaseItem(null)}
      />

      <UpdateModal
        visible={Boolean(updateModalInfo)}
        updateInfo={updateModalInfo}
        triggerSource="manual"
        onDisableAutoUpdate={() => {
          setAutoUpdateEnabled(false);
          saveAutoUpdateEnabled(false);
        }}
        onClose={() => setUpdateModalInfo(null)}
      />
      <ToastBanner message={toastMessage} onHide={() => setToastMessage(null)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#0f172a',
  },
  header: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 6,
  },
  headerWide: {
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: '#f8fafc',
  },
  container: {
    padding: 18,
    gap: 18,
    paddingBottom: 40,
  },
  containerWide: {
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  card: {
    backgroundColor: '#1e293b',
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: '#334155',
  },
  avatarRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarCircle: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: '#3b82f6',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 13,
  },
  avatarLetter: {
    fontSize: 20,
    fontWeight: '800',
    color: '#ffffff',
  },
  profileInfo: {
    flex: 1,
  },
  profileTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  studentName: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    color: '#f8fafc',
  },
  schoolYearBadge: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 2.5,
  },
  schoolYearBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#94a3b8',
  },
  studentClass: {
    fontSize: 12.5,
    color: '#38bdf8',
    marginTop: 3,
    fontWeight: '600',
  },
  studentEducator: {
    fontSize: 12.5,
    color: '#38bdf8',
    marginTop: 2,
    fontWeight: '600',
  },
  section: {
    gap: 8,
  },
  sectionHeader: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#94a3b8',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginLeft: 4,
  },
  presetBarContainer: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 4,
  },
  presetTabsScroll: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  presetTab: {
    paddingHorizontal: 13,
    paddingVertical: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  presetTabActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.16)',
    borderColor: '#38bdf8',
  },
  presetTabText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#94a3b8',
  },
  presetTabTextActive: {
    color: '#f8fafc',
    fontWeight: '700',
  },
  presetAddBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 9,
  },
  presetAddBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#38bdf8',
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  deletePresetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  deletePresetText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#ef4444',
  },
  inputGroup: {
    gap: 5,
  },
  inputLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#cbd5e1',
  },
  textInput: {
    backgroundColor: '#0f172a',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#334155',
    paddingHorizontal: 12,
    paddingVertical: 9,
    color: '#f8fafc',
    fontSize: 13,
  },
  textInputMultiline: {
    minHeight: 54,
    textAlignVertical: 'top',
  },
  advancedToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  advancedToggleText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#94a3b8',
  },
  advancedFieldsWrap: {
    gap: 10,
    paddingTop: 2,
  },
  templateButtonsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  resetTemplateBtn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 11,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  resetTemplateBtnText: {
    color: '#94a3b8',
    fontSize: 13,
    fontWeight: '600',
  },
  saveTemplateBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#3b82f6',
    paddingVertical: 10,
    borderRadius: 11,
  },
  saveTemplateBtnText: {
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '700',
  },
  divider: {
    height: 1,
    backgroundColor: '#334155',
    marginVertical: 11,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 3,
  },
  folderMainTap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  actionTitle: {
    fontSize: 14,
    color: '#f8fafc',
    fontWeight: '600',
  },
  actionText: {
    flex: 1,
    fontSize: 14,
    color: '#f8fafc',
    fontWeight: '600',
  },
  actionSubText: {
    fontSize: 11.5,
    color: '#94a3b8',
    marginTop: 2,
  },
  inlineResetPill: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  inlineResetPillText: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#cbd5e1',
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 3,
  },
  versionValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  versionBetaBadge: {
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.45)',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  versionBetaBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: '#fbbf24',
    letterSpacing: 0.4,
  },
  betaChannelChipActive: {
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderColor: '#f59e0b',
  },
  betaChannelChipTextActive: {
    color: '#fbbf24',
    fontWeight: '700',
  },
  channelDescText: {
    fontSize: 11.5,
    color: '#94a3b8',
    lineHeight: 16,
  },
  infoLabel: {
    fontSize: 13.5,
    color: '#94a3b8',
  },
  infoValue: {
    fontSize: 13.5,
    fontWeight: '600',
    color: '#f8fafc',
  },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#ef444415',
    borderWidth: 1,
    borderColor: '#ef444440',
    paddingVertical: 14,
    borderRadius: 14,
    marginTop: 4,
  },
  logoutButtonText: {
    color: '#ef4444',
    fontSize: 15,
    fontWeight: '700',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchTextCol: {
    flex: 1,
  },
  switchTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#f8fafc',
  },
  switchDesc: {
    fontSize: 12,
    color: '#94a3b8',
    marginTop: 2,
    lineHeight: 16,
  },
  settingBlock: {
    gap: 8,
  },
  settingLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: '#94a3b8',
  },
  intervalOptionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  intervalChip: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  intervalChipActive: {
    backgroundColor: '#38bdf820',
    borderColor: '#38bdf8',
  },
  intervalChipText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#94a3b8',
  },
  intervalChipTextActive: {
    color: '#38bdf8',
    fontWeight: '700',
  },
  expoGoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0369a120',
    borderWidth: 1,
    borderColor: '#38bdf840',
    borderRadius: 11,
    paddingHorizontal: 11,
    paddingVertical: 8,
    gap: 8,
  },
  expoGoBannerDesc: {
    flex: 1,
    fontSize: 11.5,
    color: '#cbd5e1',
    lineHeight: 15,
  },
  notifPermBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.42)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  notifPermBannerText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '600',
    color: '#fcd34d',
  },
  notifPermActionPill: {
    backgroundColor: '#f59e0b',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  notifPermActionText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#0f172a',
  },
  notifLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  customIntervalBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 5,
    gap: 5,
    flexShrink: 0,
  },
  customIntervalInput: {
    width: 42,
    color: '#f8fafc',
    fontSize: 13.5,
    fontWeight: '700',
    textAlign: 'right',
    paddingVertical: 0,
  },
  customIntervalUnit: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  intervalHintText: {
    fontSize: 11,
    color: '#fbbf24',
    fontWeight: '600',
  },
  quietTimeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 2,
  },
  quietTimePill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  quietTimePillLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#64748b',
  },
  quietTimePillValue: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#f8fafc',
  },
  compactSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  compactSwitchLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  compactSwitchLabel: {
    fontSize: 13.5,
    fontWeight: '600',
    color: '#e2e8f0',
  },
  compactSwitchSub: {
    fontSize: 11.5,
    fontWeight: '600',
    color: '#64748b',
  },
  categoryPillsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  categoryPill: {
    flexBasis: '48%',
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
  categoryPillActive: {
    backgroundColor: 'rgba(56, 189, 248, 0.13)',
    borderColor: '#38bdf8',
  },
  categoryPillText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: '#64748b',
    flexShrink: 1,
  },
  categoryPillTextActive: {
    color: '#e0f2fe',
    fontWeight: '700',
  },
  notifActionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  notifActionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingVertical: 9,
  },
  notifActionBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#e2e8f0',
  },
  timePickerOverlay: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  timePickerSheet: {
    width: '100%',
    maxWidth: 320,
    backgroundColor: '#1e293b',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 18,
    gap: 14,
  },
  timePickerSheetWide: {
    maxWidth: 340,
  },
  timePickerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  timePickerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#f8fafc',
  },
  timePickerDisplayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
  },
  timeStepperCol: {
    alignItems: 'center',
    gap: 6,
  },
  timeColCaption: {
    fontSize: 11,
    fontWeight: '600',
    color: '#94a3b8',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginBottom: 2,
  },
  timeStepBtn: {
    width: 68,
    height: 36,
    borderRadius: 10,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  timeStepInput: {
    width: 68,
    height: 46,
    borderRadius: 12,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    fontSize: 28,
    fontWeight: '800',
    color: '#f8fafc',
    textAlign: 'center',
    paddingVertical: 0,
  },
  timePickerColon: {
    fontSize: 28,
    fontWeight: '800',
    color: '#64748b',
    marginTop: 18,
  },
  timePickerSaveBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 11,
    paddingVertical: 11,
    alignItems: 'center',
  },
  timePickerSaveText: {
    color: '#ffffff',
    fontSize: 14,
    fontWeight: '700',
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  restoreAllLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#38bdf8',
  },
  hiddenItemsList: {
    gap: 2,
  },
  diagCountBadge: {
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 2,
    minWidth: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  diagCountBadgeText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#38bdf8',
  },
  diagModalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(2, 6, 23, 0.78)',
    justifyContent: 'flex-end',
  },
  diagModalSheet: {
    backgroundColor: '#0f172a',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    borderColor: '#334155',
    maxHeight: '86%',
    minHeight: '55%',
    paddingTop: 16,
    paddingHorizontal: 16,
    gap: 12,
  },
  diagModalSheetWide: {
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  diagModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  diagModalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  diagModalTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#f8fafc',
  },
  diagModalCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#1e293b',
    alignItems: 'center',
    justifyContent: 'center',
  },
  diagToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  diagCopyBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#2563eb',
    paddingVertical: 10,
    borderRadius: 12,
  },
  diagCopyBtnSuccess: {
    backgroundColor: '#059669',
  },
  diagCopyBtnText: {
    color: '#ffffff',
    fontSize: 13.5,
    fontWeight: '700',
  },
  diagClearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
  },
  diagClearBtnText: {
    color: '#f87171',
    fontSize: 13,
    fontWeight: '700',
  },
  diagLogsScroll: {
    flex: 1,
  },
  diagLogsContent: {
    gap: 8,
    paddingBottom: 12,
  },
  diagEmptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
    paddingHorizontal: 24,
    gap: 8,
  },
  diagEmptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#cbd5e1',
  },
  diagEmptyDesc: {
    fontSize: 12.5,
    color: '#64748b',
    textAlign: 'center',
    lineHeight: 18,
  },
  diagEntryCard: {
    backgroundColor: '#1e293b',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 11,
    gap: 5,
  },
  diagEntryTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  diagLevelBadge: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  diagLevelBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  diagEntryTag: {
    flex: 1,
    fontSize: 12,
    fontWeight: '700',
    color: '#e2e8f0',
  },
  diagEntryTimestamp: {
    fontSize: 11,
    color: '#64748b',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  diagEntryMessage: {
    fontSize: 12.5,
    color: '#f1f5f9',
    lineHeight: 17,
  },
  diagEntryDetails: {
    fontSize: 11.5,
    color: '#94a3b8',
    backgroundColor: '#0f172a',
    borderRadius: 8,
    padding: 8,
    marginTop: 2,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  ohneTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  soundSlotsList: {
    marginTop: 10,
    gap: 8,
  },
  soundSlotRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#0f172a',
    borderWidth: 1,
    borderColor: '#334155',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  soundSlotBadge: {
    width: 34,
    height: 34,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  soundSlotBadgeText: {
    fontSize: 13.5,
    fontWeight: '900',
    includeFontPadding: false,
  },
  soundSlotTitle: {
    color: '#f8fafc',
    fontSize: 13,
    fontWeight: '700',
  },
  soundSlotSub: {
    color: '#94a3b8',
    fontSize: 11.5,
    marginTop: 1,
  },
  soundSlotActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  soundSlotBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#334155',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ohneTestBlock: {
    gap: 10,
  },
  ohneTestHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  ohneTestTitle: {
    color: '#fde68a',
    fontSize: 13,
    fontWeight: '700',
  },
  ohneTestChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  ohneTestChip: {
    minWidth: 38,
    height: 34,
    paddingHorizontal: 10,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 5,
  },
  ohneTestChipRandom: {
    backgroundColor: 'rgba(245, 158, 11, 0.16)',
    borderColor: 'rgba(245, 158, 11, 0.55)',
  },
  ohneTestChipRandomText: {
    color: '#fbbf24',
    fontSize: 12.5,
    fontWeight: '800',
  },
  ohneTestChipText: {
    fontSize: 13,
    fontWeight: '800',
    includeFontPadding: false,
  },
});
