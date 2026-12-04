import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  getEffectiveBottomInset,
  WIDE_LAYOUT_BREAKPOINT,
} from '@/constants/layout';
import { DaySchedule, TimetableLesson } from '@/types/librus';
import { formatMinutesToHM, parseHM } from '@/utils/dates';
import { LessonCard } from './LessonCard';

export const PX_PER_MIN = 1.7;
export const MIN_LESSON_CARD_HEIGHT = 66;
const MIN_VISUAL_DURATION_MIN = Math.ceil((MIN_LESSON_CARD_HEIGHT + 2) / PX_PER_MIN);
const HOUR_COLUMN_WIDTH = 52;
const DEFAULT_START_MIN = 8 * 60; // 08:00
const DEFAULT_END_MIN = 15 * 60;  // 15:00

interface TimeGridProps {
  day: DaySchedule;
  isToday: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onPressLesson: (day: DaySchedule, lesson: TimetableLesson, index: number) => void;
  onLongPressLesson?: (day: DaySchedule, lesson: TimetableLesson, index: number) => void;
}

export const TimeGrid: React.FC<TimeGridProps> = ({
  day,
  isToday,
  isRefreshing,
  onRefresh,
  onPressLesson,
  onLongPressLesson,
}) => {
  const scrollRef = useRef<ScrollView>(null);
  const didAutoScrollRef = useRef(false);
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isWideScreen = windowWidth >= WIDE_LAYOUT_BREAKPOINT;
  const effectiveBottomInset = getEffectiveBottomInset(
    insets.bottom,
    isWideScreen
  );
  const bottomScrollPadding = isWideScreen ? effectiveBottomInset + 132 : 116;

  const regularLessons = useMemo(
    () => (day.lessons || []).filter((l) => !l.isStandaloneEvent),
    [day.lessons]
  );
  const isFreeDay = Boolean(
    day.isFreeDay || regularLessons.some((l) => l.isFreeDay)
  );
  const freeDayReason =
    day.freeDayLabel &&
    !/^dzie[ńn]\s+woln/i.test(day.freeDayLabel.trim())
      ? day.freeDayLabel.trim()
      : undefined;

  const [nowMinutes, setNowMinutes] = useState<number>(() => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  });

  useEffect(() => {
    if (!isToday) return;
    const updateNow = () => {
      const now = new Date();
      setNowMinutes(now.getHours() * 60 + now.getMinutes());
    };
    updateNow();
    const timer = setInterval(updateNow, 30 * 1000);
    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        updateNow();
      }
    });
    return () => {
      clearInterval(timer);
      appStateSub.remove();
    };
  }, [isToday]);

  const { gridStartMin, gridEndMin, hours } = useMemo(() => {
    if (!day.lessons || day.lessons.length === 0) {
      const hrs: number[] = [];
      for (let m = DEFAULT_START_MIN; m <= DEFAULT_END_MIN; m += 60) {
        hrs.push(m);
      }
      return {
        gridStartMin: DEFAULT_START_MIN,
        gridEndMin: DEFAULT_END_MIN,
        hours: hrs,
      };
    }

    let minStart = Infinity;
    let maxEnd = -Infinity;

    for (const lesson of day.lessons) {
      const s = parseHM(lesson.startTime || lesson.timeSpan.split('-')[0] || '08:00');
      const e = parseHM(lesson.endTime || lesson.timeSpan.split('-')[1] || '08:45');
      if (s > 0 && s < minStart) minStart = s;
      if (e > maxEnd) maxEnd = e;
    }

    if (!isFinite(minStart)) minStart = DEFAULT_START_MIN;
    if (!isFinite(maxEnd)) maxEnd = DEFAULT_END_MIN;

    const roundedStart = Math.floor(minStart / 60) * 60;
    const roundedEnd = Math.max(
      Math.ceil(maxEnd / 60) * 60,
      roundedStart + 6 * 60
    );

    const hrs: number[] = [];
    for (let m = roundedStart; m <= roundedEnd; m += 60) {
      hrs.push(m);
    }

    return {
      gridStartMin: roundedStart,
      gridEndMin: roundedEnd,
      hours: hrs,
    };
  }, [day.lessons]);

  const layoutColumns = useMemo(() => {
    const lessonsList = day.lessons || [];
    const items = lessonsList.map((lesson, idx) => {
      const startMin = parseHM(
        lesson.startTime || lesson.timeSpan.split('-')[0] || '08:00'
      );
      const rawEndMin = parseHM(
        lesson.endTime || lesson.timeSpan.split('-')[1] || '08:45'
      );
      const endMin = Math.max(rawEndMin, startMin + 15);
      // Use visualEndMin for collision layout so short cards (<40 min) rendered at
      // MIN_LESSON_CARD_HEIGHT never overlap a back-to-back card immediately below
      const visualEndMin = Math.max(endMin, startMin + MIN_VISUAL_DURATION_MIN);
      const isGhostedCancelled =
        !lesson.isStandaloneEvent && Boolean(lesson.isCancelled || lesson.isFreeDay);
      return {
        idx,
        startMin,
        endMin,
        visualEndMin,
        isGhostedCancelled,
        columnIndex: 0,
        columnCount: 1,
      };
    });

    for (let i = 0; i < items.length; i++) {
      // Only split columns among cards of the same layer (active/standalone vs ghosted cancelled)
      // so active Poprawa/Konsultacje cards sit full-width on top of ghosted free-day lessons
      const overlapping = items.filter(
        (other) =>
          other.isGhostedCancelled === items[i].isGhostedCancelled &&
          other.startMin < items[i].visualEndMin &&
          other.visualEndMin > items[i].startMin
      );
      if (overlapping.length > 1) {
        overlapping.forEach((entry, colIdx) => {
          entry.columnIndex = colIdx;
          entry.columnCount = overlapping.length;
        });
      }
    }

    return items;
  }, [day.lessons]);

  const maxCardBottom = useMemo(() => {
    let maxBottom = (gridEndMin - gridStartMin) * PX_PER_MIN;
    for (const item of layoutColumns) {
      const top = Math.max(0, (item.startMin - gridStartMin) * PX_PER_MIN);
      const rawHeight = (item.endMin - item.startMin) * PX_PER_MIN;
      const renderedHeight = Math.max(rawHeight - 2, MIN_LESSON_CARD_HEIGHT);
      if (top + renderedHeight > maxBottom) {
        maxBottom = top + renderedHeight;
      }
    }
    return maxBottom;
  }, [layoutColumns, gridEndMin, gridStartMin]);

  const totalGridHeight = maxCardBottom;
  const showNowLine =
    isToday && nowMinutes >= gridStartMin - 15 && nowMinutes <= gridEndMin + 15;
  const nowTop = Math.max(0, (nowMinutes - gridStartMin) * PX_PER_MIN);

  useEffect(() => {
    if (isToday && showNowLine && !didAutoScrollRef.current && day.lessons.length > 0) {
      didAutoScrollRef.current = true;
      const targetOffset = Math.max(0, nowTop - 160);
      setTimeout(() => {
        scrollRef.current?.scrollTo({ y: targetOffset, animated: true });
      }, 120);
    }
  }, [isToday, showNowLine, nowTop, day.lessons.length]);

  if (!day.lessons || day.lessons.length === 0) {
    return (
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.emptyScrollContent,
          { paddingBottom: bottomScrollPadding },
        ]}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={onRefresh}
            tintColor="#3b82f6"
            colors={['#3b82f6']}
          />
        }>
        <View
          style={[
            styles.emptyCard,
            isFreeDay && styles.emptyCardFreeDay,
          ]}>
          <View
            style={[
              styles.emptyIconCircle,
              isFreeDay && styles.emptyIconCircleFreeDay,
            ]}>
            <Ionicons
              name={isFreeDay ? 'sunny-outline' : 'calendar-clear-outline'}
              size={32}
              color={isFreeDay ? '#f87171' : '#64748b'}
            />
          </View>
          <Text style={styles.emptyTitle}>
            {isFreeDay ? 'Dzień wolny od szkoły' : 'Brak lekcji w tym dniu'}
          </Text>
          {isFreeDay ? (
            freeDayReason ? (
              <Text style={styles.emptySubtitle}>{freeDayReason}</Text>
            ) : null
          ) : (
            <Text style={styles.emptySubtitle}>
              W wybranym dniu nie zaplanowano zajęć lekcyjnych.
            </Text>
          )}
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      contentContainerStyle={[
        styles.scrollContent,
        { paddingBottom: bottomScrollPadding },
      ]}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={isRefreshing}
          onRefresh={onRefresh}
          tintColor="#3b82f6"
          colors={['#3b82f6']}
        />
      }>
      <View style={[styles.gridContainer, { height: totalGridHeight + 28 }]}>
        {/* Hour lines & left labels */}
        {hours.map((hourMin) => {
          const top = (hourMin - gridStartMin) * PX_PER_MIN;
          return (
            <View
              key={hourMin}
              pointerEvents="none"
              style={[styles.hourRow, { top }]}>
              <Text style={styles.hourLabel}>{formatMinutesToHM(hourMin)}</Text>
              <View style={styles.hourLine} />
            </View>
          );
        })}

        {/* Lessons track */}
        <View style={styles.cardsTrack}>
          {day.lessons.map((lesson, index) => {
            const colInfo = layoutColumns[index];
            const startMin =
              colInfo?.startMin ??
              parseHM(lesson.startTime || lesson.timeSpan.split('-')[0] || '08:00');
            const endMin =
              colInfo?.endMin ??
              parseHM(lesson.endTime || lesson.timeSpan.split('-')[1] || '08:45');
            const duration = Math.max(endMin - startMin, 15);
            const top = Math.max(0, (startMin - gridStartMin) * PX_PER_MIN);
            const height = duration * PX_PER_MIN;

            return (
              <LessonCard
                key={lesson.id}
                lesson={lesson}
                top={top}
                height={height}
                columnIndex={colInfo?.columnIndex ?? 0}
                columnCount={colInfo?.columnCount ?? 1}
                onPress={() => onPressLesson(day, lesson, index)}
                onLongPress={
                  onLongPressLesson
                    ? () => onLongPressLesson(day, lesson, index)
                    : undefined
                }
              />
            );
          })}

          {/* Red "now" indicator line */}
          {showNowLine && (
            <View
              pointerEvents="none"
              style={[styles.nowLineContainer, { top: nowTop }]}>
              <View style={styles.nowDot} />
              <View style={styles.nowLine} />
            </View>
          )}
        </View>
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: 14,
    paddingBottom: 112,
    paddingHorizontal: 14,
  },
  emptyScrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    paddingBottom: 112,
  },
  gridContainer: {
    position: 'relative',
    width: '100%',
  },
  hourRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    transform: [{ translateY: -7 }],
  },
  hourLabel: {
    width: HOUR_COLUMN_WIDTH,
    color: '#64748b',
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'left',
  },
  hourLine: {
    flex: 1,
    height: 1,
    backgroundColor: 'rgba(51, 65, 85, 0.55)',
  },
  cardsTrack: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: HOUR_COLUMN_WIDTH,
    right: 0,
  },
  nowLineContainer: {
    position: 'absolute',
    left: -6,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 20,
    transform: [{ translateY: -4 }],
  },
  nowDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#ef4444',
  },
  nowLine: {
    flex: 1,
    height: 2,
    backgroundColor: '#ef4444',
  },
  emptyCard: {
    backgroundColor: '#1e293b',
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#334155',
    padding: 28,
    alignItems: 'center',
  },
  emptyCardFreeDay: {
    borderColor: 'rgba(239, 68, 68, 0.45)',
    backgroundColor: 'rgba(30, 41, 59, 0.9)',
  },
  emptyIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#0f172a',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  emptyIconCircleFreeDay: {
    backgroundColor: 'rgba(239, 68, 68, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(239, 68, 68, 0.35)',
  },
  emptyTitle: {
    color: '#f8fafc',
    fontSize: 17,
    fontWeight: '700',
    marginBottom: 6,
  },
  emptySubtitle: {
    color: '#94a3b8',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
});
