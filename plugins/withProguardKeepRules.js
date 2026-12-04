const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('expo/config-plugins');

const MARKER_START = '# --- LIGMUS R8 KEEP RULES START ---';
const MARKER_END = '# --- LIGMUS R8 KEEP RULES END ---';

const PROGUARD_RULES_BLOCK = `${MARKER_START}
# Keep Expo autolinked package/module lists (loaded reflectively via Class.forName in TaskServiceProviderHelper & ExpoModulesHelper)
-keep class expo.modules.ExpoModulesPackageList { *; }
-keep class inline.modules.ExpoInlineModulesList { *; }
-keep class * implements expo.modules.core.interfaces.Package { *; }
-keep class * implements expo.modules.interfaces.taskManager.TaskServiceProviderInterface { *; }
-keep class * implements expo.modules.interfaces.taskManager.TaskConsumerInterface { *; }
-keep class expo.modules.interfaces.taskManager.** { *; }

# Keep Expo Headless App Loader (loaded reflectively via Class.forName in AppLoaderProvider)
-keep class expo.modules.adapters.react.apploader.** { *; }
-keep class expo.modules.apploader.** { *; }
-keep class * implements expo.modules.apploader.HeadlessAppLoader { *; }

# Keep Expo Record Field annotation (prevents R8 NPE in RecordTypeConverter)
-keep interface expo.modules.kotlin.records.Record
-keep @interface expo.modules.kotlin.records.Field { *; }

# Keep Expo BackgroundTask & TaskManager consumers
-keep class expo.modules.backgroundtask.** { *; }
-keep class expo.modules.taskManager.** { *; }

# Keep AndroidX WorkManager workers & RoomDatabase reflective constructors
-keep class * extends androidx.work.ListenableWorker { <init>(...); }
-keep class * extends androidx.work.Worker { <init>(...); }
-keep class * extends androidx.work.InputMerger { <init>(...); }
-keep class * extends androidx.room.RoomDatabase { <init>(); }
${MARKER_END}`;

function withProguardKeepRules(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const proguardPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        'app',
        'proguard-rules.pro'
      );

      let existing = '';
      if (fs.existsSync(proguardPath)) {
        existing = fs.readFileSync(proguardPath, 'utf8');
      }

      const markerRegex = new RegExp(
        `${MARKER_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${MARKER_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`,
        'g'
      );

      let updated;
      if (markerRegex.test(existing)) {
        updated = existing.replace(markerRegex, PROGUARD_RULES_BLOCK);
      } else {
        const trimmed = existing.trimEnd();
        updated = trimmed
          ? `${trimmed}\n\n${PROGUARD_RULES_BLOCK}\n`
          : `${PROGUARD_RULES_BLOCK}\n`;
      }

      fs.writeFileSync(proguardPath, updated, 'utf8');
      return modConfig;
    },
  ]);
}

module.exports = withProguardKeepRules;
