import Toybox.Lang;
import Toybox.WatchUi;

class NextTrainDelegate extends WatchUi.BehaviorDelegate {
    function initialize() {
        BehaviorDelegate.initialize();
    }

    // Touch swipe is primary on both fr165m and vivoactive5.
    function onSwipe(swipeEvent as WatchUi.SwipeEvent) as Boolean {
        // TODO(v1): Left/Right switches cards, Up/Down switches stops.
        return false;
    }

    function onNextPage() as Boolean {
        // TODO(v1): Switch to next stop (physical button support on fr165m).
        return false;
    }

    function onPreviousPage() as Boolean {
        // TODO(v1): Switch to previous stop (physical button support on fr165m).
        return false;
    }
}
