import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useLibrus } from '@/context/LibrusContext';
import { Grade, SubjectGrades } from '@/types/librus';
import { GradeDetailsModal, getGradeColor } from '@/components/grade-details-modal';
import { GradeCaseModal } from '@/components/grade-case-modal';
import {
  computeSpoilerFreeSubjectAverage,
  PendingGradeCase,
} from '@/services/ohnePixelMod';
import { resolveGradeKind } from '@/utils/grades';
import {
  getEffectiveBottomInset,
  WIDE_LAYOUT_BREAKPOINT,
} from '@/constants/layout';

export default function GradesScreen() {
  const params = useLocalSearchParams<{
    subjectId?: string;
    gradeId?: string;
    openCase?: string;
    jumpTs?: string;
  }>();
  const { grades, isLoading, refreshData, unrevealedGradeIds, markGradeRevealed } =
    useLibrus();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const isWideScreen = windowWidth >= WIDE_LAYOUT_BREAKPOINT;

  const [selectedSemester, setSelectedSemester] = useState<1 | 2>(1);
  const [hasInitializedSemester, setHasInitializedSemester] = useState(false);
  const handledGradeParamRef = useRef<string | null>(null);
  const [activeCaseItem, setActiveCaseItem] = useState<PendingGradeCase | null>(null);

  // Modal State
  const [modalState, setModalState] = useState<{
    visible: boolean;
    subjectName: string;
    grades: Grade[];
    initialIndex: number;
  }>({
    visible: false,
    subjectName: '',
    grades: [],
    initialIndex: 0,
  });

  // Automatically detect and set active semester to the one with the newest grade
  useEffect(() => {
    if (!hasInitializedSemester && grades.length > 0) {
      let latestSem1Date = 0;
      let latestSem2Date = 0;

      for (const s of grades) {
        for (const g of s.grades) {
          const time = new Date(g.date).getTime() || 0;
          if (g.semester === 1 && time > latestSem1Date) latestSem1Date = time;
          if (g.semester === 2 && time > latestSem2Date) latestSem2Date = time;
        }
      }

      const targetSem: 1 | 2 = latestSem2Date > latestSem1Date ? 2 : 1;
      Promise.resolve().then(() => {
        setSelectedSemester(targetSem);
        setHasInitializedSemester(true);
      });
    }
  }, [grades, hasInitializedSemester]);

  // Support deep-linking from "Ostatnia aktywność" & notifications (?subjectId=...&gradeId=...&openCase=1)
  useEffect(() => {
    const gradeId = typeof params.gradeId === 'string' ? params.gradeId : '';
    const subjectId = typeof params.subjectId === 'string' ? params.subjectId : '';
    const openCase = typeof params.openCase === 'string' ? params.openCase : '';
    const jumpTs = typeof params.jumpTs === 'string' ? params.jumpTs : '';
    if (!gradeId || grades.length === 0) return;

    const paramKey = `${subjectId}|${gradeId}|${openCase}|${jumpTs}`;
    if (handledGradeParamRef.current === paramKey) return;

    const targetSubj =
      grades.find((s) => s.id === subjectId) ??
      grades.find((s) => s.grades.some((g) => g.id === gradeId));
    if (!targetSubj) return;

    const targetGrade = targetSubj.grades.find((g) => g.id === gradeId);
    if (!targetGrade) return;

    handledGradeParamRef.current = paramKey;

    if (unrevealedGradeIds.has(targetGrade.id)) {
      Promise.resolve().then(() => {
        setSelectedSemester(targetGrade.semester);
        setHasInitializedSemester(true);
        setActiveCaseItem({
          subjectId: targetSubj.id,
          subjectName: targetSubj.subjectName,
          grade: targetGrade,
        });
      });
      return;
    }

    const semGrades = targetSubj.grades
      .filter((g) => g.semester === targetGrade.semester && !unrevealedGradeIds.has(g.id))
      .sort((a, b) => (new Date(b.date).getTime() || 0) - (new Date(a.date).getTime() || 0));
    const idx = Math.max(
      0,
      semGrades.findIndex((g) => g.id === gradeId)
    );

    Promise.resolve().then(() => {
      setSelectedSemester(targetGrade.semester);
      setHasInitializedSemester(true);
      setModalState({
        visible: true,
        subjectName: targetSubj.subjectName,
        grades: semGrades.length > 0 ? semGrades : [targetGrade],
        initialIndex: idx,
      });
    });
  }, [params.subjectId, params.gradeId, params.openCase, params.jumpTs, grades, unrevealedGradeIds]);

  const unrevealedCasesList = useMemo<PendingGradeCase[]>(() => {
    if (unrevealedGradeIds.size === 0) return [];
    const list: PendingGradeCase[] = [];
    for (const s of grades) {
      for (const g of s.grades) {
        if (unrevealedGradeIds.has(g.id)) {
          list.push({
            subjectId: s.id,
            subjectName: s.subjectName,
            grade: g,
          });
        }
      }
    }
    list.sort(
      (a, b) => (new Date(b.grade.date).getTime() || 0) - (new Date(a.grade.date).getTime() || 0)
    );
    return list;
  }, [grades, unrevealedGradeIds]);

  // Compute spoiler-free total GPA for selected semester
  const validAverages = grades
    .map((s) => computeSpoilerFreeSubjectAverage(s, selectedSemester, unrevealedGradeIds))
    .filter((avg): avg is number => avg !== null && avg > 0);

  const totalGpa =
    validAverages.length > 0
      ? (validAverages.reduce((acc, curr) => acc + curr, 0) / validAverages.length).toFixed(2)
      : '--';

  // Sort subjects: subjects with most recent grades appear at the top
  const sortedSubjects = useMemo(() => {
    return [...grades].sort((a, b) => {
      const aGrades = a.grades.filter((g) => g.semester === selectedSemester);
      const bGrades = b.grades.filter((g) => g.semester === selectedSemester);

      if (aGrades.length > 0 && bGrades.length === 0) return -1;
      if (aGrades.length === 0 && bGrades.length > 0) return 1;
      if (aGrades.length === 0 && bGrades.length === 0) {
        return a.subjectName.localeCompare(b.subjectName);
      }

      const aLatest = Math.max(...aGrades.map((g) => new Date(g.date).getTime() || 0));
      const bLatest = Math.max(...bGrades.map((g) => new Date(g.date).getTime() || 0));

      if (bLatest !== aLatest) {
        return bLatest - aLatest;
      }

      return a.subjectName.localeCompare(b.subjectName);
    });
  }, [grades, selectedSemester]);

  const getAvgColor = (avg: number | null) => {
    if (!avg) return '#94a3b8';
    if (avg >= 4.75) return '#10b981';
    if (avg >= 3.75) return '#3b82f6';
    if (avg >= 2.75) return '#f59e0b';
    return '#ef4444';
  };

  const openGradeModal = (subjectName: string, subjectGrades: Grade[], index: number) => {
    setModalState({
      visible: true,
      subjectName,
      grades: subjectGrades,
      initialIndex: index,
    });
  };

  const closeModal = () => {
    setModalState((prev) => ({ ...prev, visible: false }));
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Oceny</Text>
        <View style={styles.gpaBadge}>
          <Text style={styles.gpaLabel}>Średnia: </Text>
          <Text style={styles.gpaValue}>{totalGpa}</Text>
        </View>
      </View>

      {/* Semester Switcher */}
      <View style={styles.semesterTabs}>
        <TouchableOpacity
          style={[styles.semesterTab, selectedSemester === 1 && styles.semesterTabActive]}
          onPress={() => setSelectedSemester(1)}>
          <Text
            style={[
              styles.semesterTabText,
              selectedSemester === 1 && styles.semesterTabTextActive,
            ]}>
            Semestr 1
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.semesterTab, selectedSemester === 2 && styles.semesterTabActive]}
          onPress={() => setSelectedSemester(2)}>
          <Text
            style={[
              styles.semesterTabText,
              selectedSemester === 2 && styles.semesterTabTextActive,
            ]}>
            Semestr 2
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.listContainer,
          isWideScreen && styles.listContainerWide,
          {
            paddingBottom: Math.max(
              getEffectiveBottomInset(insets.bottom, isWideScreen) + 28,
              40
            ),
          },
        ]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={isLoading} onRefresh={refreshData} tintColor="#3b82f6" />
        }>
        {unrevealedCasesList.length > 0 && (
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => setActiveCaseItem(unrevealedCasesList[0])}
            style={[styles.cratesBanner, isWideScreen && styles.cratesBannerWide]}>
            <View style={styles.cratesBannerIcon}>
              <Ionicons name="cube" size={18} color="#fbbf24" />
            </View>
            <View style={styles.cratesBannerTextCol}>
              <Text style={styles.cratesBannerTitle}>
                {unrevealedCasesList.length === 1
                  ? '1 nowa skrzynka z oceną!'
                  : `${unrevealedCasesList.length} nowe skrzynki z ocenami!`}
              </Text>
              <Text style={styles.cratesBannerSub} numberOfLines={1}>
                Dotknij, aby otworzyć w ohnePixel mod
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color="#fbbf24" />
          </TouchableOpacity>
        )}

        {sortedSubjects.map((subject: SubjectGrades) => {
          const semGrades = subject.grades
            .filter((g) => g.semester === selectedSemester)
            .sort((a, b) => {
              const timeA = new Date(a.date).getTime() || 0;
              const timeB = new Date(b.date).getTime() || 0;
              return timeB - timeA;
            });
          const revealedSemGrades = semGrades.filter((g) => !unrevealedGradeIds.has(g.id));
          const currentAvg = computeSpoilerFreeSubjectAverage(
            subject,
            selectedSemester,
            unrevealedGradeIds
          );

          const hasGrades = semGrades.length > 0;

          return (
            <TouchableOpacity
              key={subject.id}
              style={[
                styles.subjectCard,
                isWideScreen && styles.subjectCardWide,
              ]}
              activeOpacity={hasGrades ? 0.75 : 1}
              disabled={!hasGrades}
              onPress={() => {
                if (!hasGrades) return;
                const firstUnrevealed = semGrades.find((g) => unrevealedGradeIds.has(g.id));
                if (firstUnrevealed) {
                  setActiveCaseItem({
                    subjectId: subject.id,
                    subjectName: subject.subjectName,
                    grade: firstUnrevealed,
                  });
                } else if (revealedSemGrades.length > 0) {
                  openGradeModal(subject.subjectName, revealedSemGrades, 0);
                }
              }}>
              {/* Symmetrical Card Header */}
              <View style={styles.subjectHeader}>
                <View style={styles.subjectTitleCol}>
                  <Text style={styles.subjectName}>{subject.subjectName}</Text>
                  <Text style={styles.subjectCount}>
                    {semGrades.length} {semGrades.length === 1 ? 'ocena' : 'ocen'}
                  </Text>
                </View>

                {currentAvg !== null && (
                  <View
                    style={[
                      styles.averageBadge,
                      { backgroundColor: getAvgColor(currentAvg) + '25' },
                    ]}>
                    <Text
                      style={[
                        styles.averageValue,
                        { color: getAvgColor(currentAvg) },
                      ]}>
                      {currentAvg.toFixed(2)}
                    </Text>
                  </View>
                )}
              </View>

              {/* Horizontal Grade Pills (Sorted Newest First) */}
              <View style={styles.pillsRow}>
                {hasGrades ? (
                  semGrades.map((g: Grade) => {
                    const isLockedCrate = unrevealedGradeIds.has(g.id);
                    if (isLockedCrate) {
                      return (
                        <TouchableOpacity
                          key={g.id}
                          activeOpacity={0.75}
                          onPress={() =>
                            setActiveCaseItem({
                              subjectId: subject.id,
                              subjectName: subject.subjectName,
                              grade: g,
                            })
                          }
                          style={[styles.gradePill, styles.crateGradePill]}>
                          <Text style={styles.crateGradePillText}>?</Text>
                        </TouchableOpacity>
                      );
                    }

                    const gradeColor = getGradeColor(g.value, resolveGradeKind(g));
                    const isImproved = !!g.correction;
                    const revealedIdx = Math.max(
                      0,
                      revealedSemGrades.findIndex((rg) => rg.id === g.id)
                    );

                    return (
                      <TouchableOpacity
                        key={g.id}
                        activeOpacity={0.7}
                        onPress={() =>
                          openGradeModal(subject.subjectName, revealedSemGrades, revealedIdx)
                        }
                        style={[
                          styles.gradePill,
                          {
                            backgroundColor: gradeColor + '20',
                            borderColor: isImproved ? gradeColor : 'transparent',
                            borderWidth: isImproved ? 2 : 1,
                          },
                        ]}>
                        <Text style={[styles.gradePillText, { color: gradeColor }]}>
                          {g.value}
                        </Text>
                      </TouchableOpacity>
                    );
                  })
                ) : (
                  <Text style={styles.noGradesText}>Brak ocen w tym semestrze</Text>
                )}
              </View>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {/* Grade Details Swipeable Carousel Modal */}
      <GradeDetailsModal
        key={`${modalState.subjectName}-${modalState.grades.length}-${modalState.initialIndex}`}
        visible={modalState.visible}
        subjectName={modalState.subjectName}
        grades={modalState.grades}
        initialIndex={modalState.initialIndex}
        onClose={closeModal}
      />

      {/* ohnePixel mod CS:GO Case-Opening Modal */}
      <GradeCaseModal
        visible={Boolean(activeCaseItem)}
        caseItem={activeCaseItem}
        remainingCount={
          activeCaseItem
            ? unrevealedCasesList.filter((c) => c.grade.id !== activeCaseItem.grade.id).length
            : 0
        }
        onRevealed={(revealedItem) => {
          markGradeRevealed(revealedItem.grade.id);
        }}
        onNextCase={() => {
          const next = unrevealedCasesList.find(
            (c) => c.grade.id !== activeCaseItem?.grade.id
          );
          if (next) {
            setSelectedSemester(next.grade.semester);
            setActiveCaseItem(next);
          } else {
            setActiveCaseItem(null);
          }
        }}
        onOpenDetails={(item) => {
          setActiveCaseItem(null);
          const subj = grades.find((s) => s.id === item.subjectId);
          if (!subj) return;
          const semGrades = subj.grades
            .filter(
              (g) =>
                g.semester === item.grade.semester &&
                (g.id === item.grade.id || !unrevealedGradeIds.has(g.id))
            )
            .sort((a, b) => (new Date(b.date).getTime() || 0) - (new Date(a.date).getTime() || 0));
          const idx = Math.max(
            0,
            semGrades.findIndex((g) => g.id === item.grade.id)
          );
          openGradeModal(subj.subjectName, semGrades.length > 0 ? semGrades : [item.grade], idx);
        }}
        onClose={() => setActiveCaseItem(null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#0f172a',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 8,
  },
  headerTitle: {
    fontSize: 24,
    fontWeight: '700',
    color: '#f8fafc',
  },
  gpaBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1e293b',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: '#334155',
  },
  gpaLabel: {
    fontSize: 13,
    color: '#94a3b8',
    fontWeight: '500',
  },
  gpaValue: {
    fontSize: 15,
    fontWeight: '700',
    color: '#38bdf8',
  },
  semesterTabs: {
    flexDirection: 'row',
    backgroundColor: '#1e293b',
    marginHorizontal: 18,
    marginTop: 8,
    borderRadius: 12,
    padding: 4,
    borderWidth: 1,
    borderColor: '#334155',
  },
  semesterTab: {
    flex: 1,
    paddingVertical: 8,
    alignItems: 'center',
    borderRadius: 8,
  },
  semesterTabActive: {
    backgroundColor: '#3b82f6',
  },
  semesterTabText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#94a3b8',
  },
  semesterTabTextActive: {
    color: '#ffffff',
  },
  listContainer: {
    padding: 18,
    gap: 12,
  },
  listContainerWide: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  subjectCard: {
    backgroundColor: '#1e293b',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#334155',
  },
  subjectCardWide: {
    width: '48.8%',
  },
  subjectHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  subjectTitleCol: {
    flex: 1,
    marginRight: 12,
  },
  subjectName: {
    fontSize: 16,
    fontWeight: '700',
    color: '#f8fafc',
  },
  subjectCount: {
    fontSize: 12,
    color: '#94a3b8',
    marginTop: 2,
    fontWeight: '500',
  },
  averageBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  averageValue: {
    fontSize: 14,
    fontWeight: '800',
  },
  pillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 14,
  },
  gradePill: {
    minWidth: 36,
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gradePillText: {
    fontSize: 15,
    fontWeight: '800',
  },
  crateGradePill: {
    backgroundColor: 'rgba(245, 158, 11, 0.22)',
    borderColor: '#f59e0b',
    borderWidth: 1.5,
  },
  crateGradePillText: {
    fontSize: 17,
    fontWeight: '900',
    color: '#fbbf24',
    includeFontPadding: false,
  },
  cratesBanner: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: 'rgba(245, 158, 11, 0.14)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.45)',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  cratesBannerWide: {
    width: '100%',
  },
  cratesBannerIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: 'rgba(245, 158, 11, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.5)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  cratesBannerTextCol: {
    flex: 1,
  },
  cratesBannerTitle: {
    color: '#fde68a',
    fontSize: 14,
    fontWeight: '800',
  },
  cratesBannerSub: {
    color: '#fcd34d',
    fontSize: 12,
    fontWeight: '500',
    opacity: 0.85,
    marginTop: 1,
  },
  noGradesText: {
    color: '#64748b',
    fontSize: 12,
    fontStyle: 'italic',
  },
});
