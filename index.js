// Register background sync task & TaskManager event listener at true JS bundle
// entry BEFORE expo-router/entry so Android WorkManager / iOS BGTaskScheduler
// headless launches always define the task without mounting React views.
import './src/services/backgroundSync';
import 'expo-router/entry';
