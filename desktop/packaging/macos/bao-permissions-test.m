/* Test entry for bao-permissions.m.
 *   bao-permissions-test            shows the permission window with both grants forced off, so no
 *                                   TCC check runs. mac-launch.test.ts starts it twice.
 *   bao-permissions-test drag APP   builds the docked guide the way Allow does, presses a point on it,
 *                                   moves 12 pt, and prints the file each press hands to AppKit's drag,
 *                                   or "none". AppKit's real drag is not started.
 *   bao-permissions-test allow      presses Allow on Device Control and Data Access the way the tour does,
 *                                   and prints what it asked of macOS, one line each: "check" (a grant
 *                                   check), "prompt" (macOS's prompt) or "open URL". Nothing reaches
 *                                   macOS: this file stands in for both calls and for openURL.
 *   bao-permissions-test place X Y W H   prints where the guide card goes over a System Settings window with
 *                                   that frame (Cocoa screen points), as "x y w h". */
#import "bao-permissions.m"
#import <objc/runtime.h>

static NSMutableArray<NSString *> *asked;

/* These replace the framework's: the linker binds bao-permissions.m's calls to this file's definitions. */
Boolean AXIsProcessTrusted(void) {
  [asked addObject:@"check"];
  return false;
}

Boolean AXIsProcessTrustedWithOptions(CFDictionaryRef options) {
  BOOL prompt = options && CFDictionaryGetValue(options, kAXTrustedCheckOptionPrompt) == kCFBooleanTrue;
  [asked addObject:prompt ? @"prompt" : @"check"];
  return false;
}

@interface NSWorkspace (BaoOpenProbe)
- (BOOL)bao_openURL:(NSURL *)url;
@end

@implementation NSWorkspace (BaoOpenProbe)
- (BOOL)bao_openURL:(NSURL *)url {
  [asked addObject:[@"open " stringByAppendingString:url.absoluteString]];
  return YES;
}
@end

static NSURL *dragged;

@interface NSView (BaoDragProbe)
- (NSDraggingSession *)bao_beginDraggingSessionWithItems:(NSArray<NSDraggingItem *> *)items event:(NSEvent *)event source:(id<NSDraggingSource>)source;
@end

@implementation NSView (BaoDragProbe)
- (NSDraggingSession *)bao_beginDraggingSessionWithItems:(NSArray<NSDraggingItem *> *)items event:(NSEvent *)event source:(id<NSDraggingSource>)source {
  dragged = items.count == 1 ? (NSURL *)items.firstObject.item : nil;
  return nil;
}
@end

static NSEvent *mouse(NSEventType type, NSWindow *window, NSPoint at) {
  return [NSEvent mouseEventWithType:type location:at modifierFlags:0 timestamp:0 windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
}

/* Presses at x on the guide's middle line, as a person would, and returns the dragged file or "none". */
static NSString *dragFrom(BaoPermissions *guide, CGFloat x) {
  NSView *bar = guide.guide.contentView;
  NSPoint at = NSMakePoint(x, NSMidY(bar.bounds));
  NSView *hit = [bar hitTest:[bar convertPoint:at toView:bar.superview]];
  dragged = nil;
  [hit mouseDown:mouse(NSEventTypeLeftMouseDown, guide.guide, at)];
  [hit mouseDragged:mouse(NSEventTypeLeftMouseDragged, guide.guide, NSMakePoint(at.x + 12, at.y + 6))];
  [hit mouseUp:mouse(NSEventTypeLeftMouseUp, guide.guide, NSMakePoint(at.x + 12, at.y + 6))];
  return dragged ? dragged.path : @"none";
}

int main(int argc, char *argv[]) {
  if (argc > 1 && strcmp(argv[1], "allow") == 0) {
    @autoreleasepool {
      asked = [NSMutableArray array];
      method_exchangeImplementations(
        class_getInstanceMethod(NSWorkspace.class, @selector(openURL:)),
        class_getInstanceMethod(NSWorkspace.class, @selector(bao_openURL:)));
      [NSApplication sharedApplication];
      BaoPermissions *tour = [BaoPermissions new];
      tour.appPath = @"/Applications/Bao.app";
      tour.guideOnly = YES;
      tour.dock = 1;
      [tour openGuide];
      [tour.guide close];
      for (NSString *line in asked) printf("%s\n", line.UTF8String);
    }
    return 0;
  }
  if (argc > 5 && strcmp(argv[1], "place") == 0) {
    NSRect settings = NSMakeRect(atof(argv[2]), atof(argv[3]), atof(argv[4]), atof(argv[5]));
    NSRect card = guideFrame(settings, 108);
    printf("%g %g %g %g\n", NSMinX(card), NSMinY(card), NSWidth(card), NSHeight(card));
    return 0;
  }
  if (argc > 2 && strcmp(argv[1], "drag") == 0) {
    @autoreleasepool {
      method_exchangeImplementations(
        class_getInstanceMethod(NSView.class, @selector(beginDraggingSessionWithItems:event:source:)),
        class_getInstanceMethod(NSView.class, @selector(bao_beginDraggingSessionWithItems:event:source:)));
      [NSApplication sharedApplication];
      BaoPermissions *guide = [BaoPermissions new];
      guide.appPath = [NSString stringWithUTF8String:argv[2]];
      guide.dock = 1;
      [guide showGuide];
      printf("icon %s\n", dragFrom(guide, 40).UTF8String);
      printf("text %s\n", dragFrom(guide, 400).UTF8String);
      guide.dock = 2;
      [guide showGuide];
      printf("files %s\n", dragFrom(guide, 400).UTF8String);
    }
    return 0;
  }
  BaoPermissionsOpts opts = {0, 1, 0, 0, NULL, 0};
  return bao_permissions_show(&opts);
}
