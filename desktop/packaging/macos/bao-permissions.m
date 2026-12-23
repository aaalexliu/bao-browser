/* Bao's permission window. It runs in the disclaimed Bao copy, so macOS asks
 * about Bao (dev.bao.desktop), not BaoOSHelper and not the terminal. */

#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <dirent.h>
#import <dlfcn.h>
#import <errno.h>
#import <fcntl.h>
#import <mach-o/dyld.h>
#import <stdio.h>
#import <stdlib.h>
#import <string.h>
#import <sys/file.h>
#import <unistd.h>
#import "bao-permissions.h"

static NSString *const kAlreadyOpen = @"Bao's permission window is already open, so Bao brought it to the front.";
static NSString *const kFocusNote = @"dev.bao.permissions.focus";
static NSString *const kHeadless = @"No screen here, so Bao did not open its permission window. On this Mac, run bao setup.";
static NSString *const kAccessibilityURL = @"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
static NSString *const kFilesURL = @"x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders";
static NSString *const kAccessibilityTitle = @"Device Control and Data Access";
static NSString *const kAccessibilityPurpose = @"Ticks Chrome's remote-debugging box and presses Chrome's Allow, so agents can use the Chrome you're signed in to.";
static NSString *const kFilesTitle = @"Google Chrome's data";
static NSString *const kFilesPurpose = @"Finds your running Chrome and its profiles, and copies a site's sign-in into Bao's own browser when you ask.";
/* Bao is usually listed already (see allowAccessibility), but a person can remove its row, so the line covers both. */
static NSString *const kDragLine = @"Turn on Bao in the list above. Not there? Drag Bao in.";
static NSString *const kFilesLine = @"Under Bao, turn on Google Chrome";
/* The guide is a rounded card, as Hex's is: a line on top and, in the Accessibility guide, a Bao row to drag. */
static const CGFloat kGuideRadius = 16;
static const CGFloat kGuideInset = 16;
static const CGFloat kGuideTileHeight = 44;
static const CGFloat kGuideLineBand = 48;
/* System Settings' sidebar width, measured on macOS 27.2. The guide sits in the pane to its right, under the
 * list it points to. Bao cannot read Settings' layout before it has the grant. */
static const CGFloat kSettingsSidebar = 232;
static const CGFloat kGuideMargin = 12;
static const CGFloat kGuideIcon = 30;
static const CGFloat kFlyingIcon = 48;
static const CGFloat kFlyingShadow = 12;
static const NSTimeInterval kFlightSeconds = 0.45;
static const NSTimeInterval kTextFadeSeconds = 0.2;

static NSString *bundlePath(void) {
  char buf[4096];
  uint32_t size = sizeof buf;
  if (_NSGetExecutablePath(buf, &size) != 0) return NSBundle.mainBundle.bundlePath;
  NSString *exe = [NSString stringWithUTF8String:buf].stringByStandardizingPath;
  NSRange marker = [exe rangeOfString:@".app/Contents/MacOS/"];
  if (marker.location == NSNotFound) return exe;
  return [exe substringToIndex:marker.location + 4];
}

static NSString *chromeFolder(void) {
  return [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/Google/Chrome"];
}

static NSString *folderState(void) {
  const char *path = chromeFolder().fileSystemRepresentation;
  DIR *dir = opendir(path);
  if (dir) {
    closedir(dir);
    return @"allowed";
  }
  return errno == ENOENT ? @"missing" : @"denied";
}

static int windowServer(void) {
  if (NSScreen.screens.count == 0) return 0;
  void *cg = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_LAZY);
  int (*connection)(void) = cg ? dlsym(cg, "CGSMainConnectionID") : NULL;
  return connection && connection() != 0;
}

/* One permission window per user. The lock sits in TMPDIR, the per-user temp folder that
 * launchd gives Finder and Terminal alike. The first window holds an flock on it until it
 * exits; macOS drops the lock with the process, so a crash leaves no stale lock.
 * Returns 1 when this process may show the window. */
static int claimWindow(void) {
  const char *tmp = getenv("TMPDIR");
  NSString *dir = tmp && tmp[0] ? [NSString stringWithUTF8String:tmp] : NSTemporaryDirectory();
  NSString *path = [dir stringByAppendingPathComponent:@"dev.bao.permissions.lock"];
  int fd = open(path.fileSystemRepresentation, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
  if (fd < 0) return 1;
  if (flock(fd, LOCK_EX | LOCK_NB) == 0) return 1;
  close(fd);
  return 0;
}

static int printCheck(void) {
  Boolean trusted = AXIsProcessTrusted();
  NSString *folder = folderState();
  printf("{\"accessibility\":%s,\"chromeFolder\":\"%s\"}\n", trusted ? "true" : "false", folder.UTF8String);
  fflush(stdout);
  return 0;
}

static CGFloat flipHeight(void) {
  for (NSScreen *screen in NSScreen.screens) {
    if (NSMinX(screen.frame) == 0 && NSMinY(screen.frame) == 0) return NSHeight(screen.frame);
  }
  return NSHeight(NSScreen.mainScreen.frame);
}

/* The frontmost large window another process with one of these names has on screen. */
static NSRect frontWindowOf(NSArray<NSString *> *names) {
  CFArrayRef list = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  if (!list) return NSZeroRect;
  NSRect found = NSZeroRect;
  CGFloat height = flipHeight();
  for (NSDictionary *info in (__bridge NSArray *)list) {
    if (![names containsObject:info[(__bridge NSString *)kCGWindowOwnerName] ?: @""]) continue;
    if ([info[(__bridge NSString *)kCGWindowOwnerPID] intValue] == getpid()) continue;
    NSDictionary *bounds = info[(__bridge NSString *)kCGWindowBounds];
    CGFloat w = [bounds[@"Width"] doubleValue];
    CGFloat h = [bounds[@"Height"] doubleValue];
    if (w < 280 || h < 180) continue;
    found = NSMakeRect([bounds[@"X"] doubleValue], height - [bounds[@"Y"] doubleValue] - h, w, h);
    break;
  }
  CFRelease(list);
  return found;
}

static NSRect settingsFrame(void) {
  return frontWindowOf(@[@"System Settings", @"System Preferences"]);
}

/* Where Bao's icon is, part of the way (0 to 1) from the Allow button to its place in the guide. It leaves
 * sideways, drops into the card and slows down as it lands. */
static NSRect flightRect(NSPoint from, NSRect to, double part) {
  double t = 1 - pow(1 - MIN(1, MAX(0, part)), 3);
  NSPoint end = NSMakePoint(NSMidX(to), NSMidY(to));
  NSPoint bend = NSMakePoint(from.x + (end.x - from.x) * 0.6, from.y + (end.y - from.y) * 0.1);
  CGFloat x = (1 - t) * (1 - t) * from.x + 2 * (1 - t) * t * bend.x + t * t * end.x;
  CGFloat y = (1 - t) * (1 - t) * from.y + 2 * (1 - t) * t * bend.y + t * t * end.y;
  CGFloat size = kFlyingIcon + (NSWidth(to) - kFlyingIcon) * t;
  return NSMakeRect(x - size / 2, y - size / 2, size, size);
}

/* Inside Settings' right pane, along its bottom edge, under the list. A Settings window too narrow for that
 * gets the card across its whole width. */
static NSRect guideFrame(NSRect settings, CGFloat height) {
  CGFloat left = NSWidth(settings) - kSettingsSidebar >= 360 ? kSettingsSidebar + kGuideMargin : kGuideMargin;
  return NSMakeRect(NSMinX(settings) + left, NSMinY(settings) + kGuideMargin, NSWidth(settings) - left - kGuideMargin, height);
}

/* Bao.app's own icon, from its CFBundleIconFile. */
static void drawBaoIcon(NSString *appPath, NSRect rect) {
  NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:appPath];
  [icon drawInRect:rect fromRect:NSZeroRect operation:NSCompositingOperationSourceOver fraction:1 respectFlipped:YES hints:nil];
}

@interface BaoFlyingIcon : NSView
@property(copy) NSString *appPath;
@end

@implementation BaoFlyingIcon
- (BOOL)isOpaque { return NO; }
- (void)drawRect:(NSRect)dirty {
  NSShadow *shadow = [NSShadow new];
  shadow.shadowOffset = NSMakeSize(0, -3);
  shadow.shadowBlurRadius = 8;
  shadow.shadowColor = [NSColor colorWithCalibratedWhite:0 alpha:0.25];
  [shadow set];
  drawBaoIcon(self.appPath, NSInsetRect(self.bounds, kFlyingShadow, kFlyingShadow));
}
@end

/* The guide card. In the Accessibility guide it is also the drag source for Bao.app,
 * so a drag that starts anywhere on the card carries Bao, as Hex's card does. */
@interface BaoGuideView : NSView <NSDraggingSource>
@property(copy) NSString *line;
@property(copy) NSString *appPath;
@property BOOL draggable;
/* While Bao's icon flies in, the card waits for it with an empty row and no text. */
@property BOOL iconAway;
@property CGFloat textAlpha;
@property NSPoint down;
@property BOOL dragging;
@end

@implementation BaoGuideView
- (instancetype)initWithFrame:(NSRect)frame {
  self = [super initWithFrame:frame];
  self.textAlpha = 1;
  return self;
}
- (BOOL)isOpaque { return NO; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (BOOL)dark {
  NSString *name = [self.effectiveAppearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]];
  return [name isEqualToString:NSAppearanceNameDarkAqua];
}
/* The row under the line that holds Bao's icon and name, the thing a person drags. */
- (NSRect)tileRect {
  return NSMakeRect(kGuideInset, kGuideInset, NSWidth(self.bounds) - kGuideInset * 2, kGuideTileHeight);
}
- (NSRect)iconRect {
  NSRect tile = [self tileRect];
  return NSMakeRect(NSMinX(tile) + 12, NSMidY(tile) - kGuideIcon / 2, kGuideIcon, kGuideIcon);
}
- (void)resetCursorRects {
  if (self.draggable) [self addCursorRect:self.bounds cursor:NSCursor.openHandCursor];
}
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
  return NSDragOperationCopy;
}
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)point operation:(NSDragOperation)operation {
  self.dragging = NO;
}
- (void)mouseDown:(NSEvent *)event { self.down = event.locationInWindow; self.dragging = NO; }
- (void)mouseDragged:(NSEvent *)event {
  if (!self.draggable || self.dragging || self.appPath.length == 0) return;
  NSPoint now = event.locationInWindow;
  if (fabs(now.x - self.down.x) < 3 && fabs(now.y - self.down.y) < 3) return;
  self.dragging = YES;
  NSURL *url = [NSURL fileURLWithPath:self.appPath];
  NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:url];
  /* The icon lifts from under the pointer, wherever on the bar the drag began. */
  NSPoint at = [self convertPoint:self.down fromView:nil];
  NSRect frame = NSMakeRect(at.x - 24, at.y - 24, 48, 48);
  NSImage *icon = [NSWorkspace.sharedWorkspace iconForFile:self.appPath];
  [item setDraggingFrame:frame contents:icon];
  [self beginDraggingSessionWithItems:@[item] event:event source:self];
}
- (void)drawRect:(NSRect)dirty {
  BOOL dark = [self dark];
  NSColor *bg = dark ? [NSColor colorWithCalibratedWhite:0.17 alpha:1] : NSColor.whiteColor;
  NSColor *fg = [NSColor colorWithCalibratedWhite:dark ? 1 : 0.1 alpha:self.textAlpha];
  NSColor *edge = [NSColor colorWithCalibratedWhite:dark ? 1 : 0 alpha:dark ? 0.16 : 0.12];
  /* The window is clear; the card is this rounded shape, so its corners show what lies behind. */
  NSBezierPath *card = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 0.5, 0.5) xRadius:kGuideRadius yRadius:kGuideRadius];
  [bg setFill];
  [card fill];
  [edge setStroke];
  card.lineWidth = 1;
  [card stroke];
  NSDictionary *textAttrs = @{
    NSFontAttributeName: [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold],
    NSForegroundColorAttributeName: fg,
  };
  /* The line sits in the band above the tile, or in the middle of a card with no tile. */
  CGFloat bandBottom = self.draggable ? NSMaxY([self tileRect]) : 0;
  CGFloat mid = (bandBottom + NSHeight(self.bounds)) / 2;
  NSString *text = [@"↑  " stringByAppendingString:self.line];
  CGFloat width = NSWidth(self.bounds) - kGuideInset * 2;
  NSRect fit = [text boundingRectWithSize:NSMakeSize(width, 60) options:NSStringDrawingUsesLineFragmentOrigin attributes:textAttrs];
  CGFloat height = ceil(NSHeight(fit));
  [text drawInRect:NSMakeRect(kGuideInset, mid - height / 2, width, height) withAttributes:textAttrs];
  if (!self.draggable) return;
  NSRect tile = [self tileRect];
  NSBezierPath *row = [NSBezierPath bezierPathWithRoundedRect:tile xRadius:10 yRadius:10];
  [[NSColor colorWithCalibratedWhite:dark ? 1 : 0 alpha:dark ? 0.1 : 0.07] setFill];
  [row fill];
  NSRect icon = [self iconRect];
  if (!self.iconAway) drawBaoIcon(self.appPath, icon);
  NSDictionary *nameAttrs = @{
    NSFontAttributeName: [NSFont systemFontOfSize:13 weight:NSFontWeightMedium],
    NSForegroundColorAttributeName: fg,
  };
  NSSize name = [@"Bao" sizeWithAttributes:nameAttrs];
  [@"Bao" drawAtPoint:NSMakePoint(NSMaxX(icon) + 10, NSMidY(tile) - name.height / 2) withAttributes:nameAttrs];
}
@end

@interface BaoCard : NSView
@property(strong) NSTextField *titleLabel;
@property(strong) NSTextField *purposeLabel;
@property(strong) NSButton *action;
@property(strong) NSTextField *allowed;
- (instancetype)initWithTitle:(NSString *)title purpose:(NSString *)purpose;
- (void)showAllowed:(BOOL)allowed button:(NSString *)button;
@end

@implementation BaoCard
- (instancetype)initWithTitle:(NSString *)title purpose:(NSString *)purpose {
  self = [super initWithFrame:NSZeroRect];
  if (!self) return nil;
  self.titleLabel = [NSTextField labelWithString:title];
  self.titleLabel.font = [NSFont systemFontOfSize:15 weight:NSFontWeightSemibold];
  self.titleLabel.textColor = NSColor.labelColor;
  self.purposeLabel = [NSTextField wrappingLabelWithString:purpose];
  self.purposeLabel.font = [NSFont systemFontOfSize:13];
  self.purposeLabel.textColor = NSColor.secondaryLabelColor;
  self.purposeLabel.maximumNumberOfLines = 3;
  self.action = [NSButton buttonWithTitle:@"Allow" target:nil action:NULL];
  self.action.bezelStyle = NSBezelStyleRounded;
  self.allowed = [NSTextField labelWithString:@"Allowed"];
  self.allowed.font = [NSFont systemFontOfSize:13 weight:NSFontWeightSemibold];
  self.allowed.textColor = NSColor.systemGreenColor;
  self.allowed.hidden = YES;
  for (NSView *view in @[self.titleLabel, self.purposeLabel, self.action, self.allowed]) [self addSubview:view];
  return self;
}
- (CGFloat)textBlockHeightForWidth:(CGFloat)width {
  CGFloat textWidth = width - 16 - 96;
  NSSize title = [self.titleLabel.cell cellSizeForBounds:NSMakeRect(0, 0, textWidth, 80)];
  NSSize purpose = [self.purposeLabel.cell cellSizeForBounds:NSMakeRect(0, 0, textWidth, 240)];
  return ceil(title.height) + 6 + ceil(purpose.height);
}
- (CGFloat)fittedHeightForWidth:(CGFloat)width {
  return 16 + [self textBlockHeightForWidth:width] + 16;
}
- (void)layout {
  [super layout];
  NSRect bounds = self.bounds;
  CGFloat textWidth = NSWidth(bounds) - 16 - 96;
  NSSize title = [self.titleLabel.cell cellSizeForBounds:NSMakeRect(0, 0, textWidth, 80)];
  NSSize purpose = [self.purposeLabel.cell cellSizeForBounds:NSMakeRect(0, 0, textWidth, 240)];
  CGFloat titleH = ceil(title.height);
  CGFloat purposeH = ceil(purpose.height);
  self.titleLabel.frame = NSMakeRect(16, NSHeight(bounds) - 16 - titleH, textWidth, titleH);
  self.purposeLabel.frame = NSMakeRect(16, 16, textWidth, purposeH);
  CGFloat mid = 16 + (purposeH + 6 + titleH) / 2;
  self.action.frame = NSMakeRect(NSWidth(bounds) - 16 - 76, mid - 14, 76, 28);
  [self.allowed sizeToFit];
  self.allowed.frame = NSMakeRect(NSWidth(bounds) - 16 - NSWidth(self.allowed.frame), mid - NSHeight(self.allowed.frame) / 2, NSWidth(self.allowed.frame), NSHeight(self.allowed.frame));
}
- (void)showAllowed:(BOOL)on button:(NSString *)button {
  self.action.hidden = on;
  self.action.title = button;
  self.allowed.hidden = !on;
  self.needsDisplay = YES;
}
- (void)drawRect:(NSRect)dirty {
  NSBezierPath *path = [NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds, 0.5, 0.5) xRadius:12 yRadius:12];
  [NSColor.controlBackgroundColor setFill];
  [path fill];
  [NSColor.separatorColor setStroke];
  path.lineWidth = 1;
  [path stroke];
}
@end

@interface BaoPermissions : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property(strong) NSWindow *window;
@property(strong) NSPanel *guide;
@property(strong) NSPanel *flyer;
@property(strong) NSTimer *flight;
@property NSPoint takeoff;
@property NSRect settledOver;
@property(strong) BaoCard *accessibilityCard;
@property(strong) BaoCard *filesCard;
@property(strong) NSTimer *timer;
@property int seam;
@property int dock;
@property BOOL asked;
@property BOOL filesTouched;
@property BOOL primed;
@property BOOL accessWasOn;
@property BOOL filesWasOn;
/* Started from the welcome tour in Bao's window: no card window, only the pane and its guide. */
@property BOOL guideOnly;
@property BOOL settingsSeen;
@property int settingsMisses;
@property(copy) NSString *appPath;
@property(copy) NSString *shotPath;
@end

@implementation BaoPermissions
- (BOOL)accessibilityOn {
  if (self.seam == 1) return NO;
  if (self.seam == 2) return YES;
  return AXIsProcessTrusted();
}
- (BOOL)filesOn {
  if (self.seam == 1) return NO;
  if (self.seam == 2) return YES;
  return [folderState() isEqualToString:@"allowed"];
}
- (void)refresh {
  BOOL access = [self accessibilityOn];
  BOOL files = [self filesOn];
  if (self.guideOnly) {
    [self refreshGuide:self.dock == 2 ? files : access];
    return;
  }
  [self.accessibilityCard showAllowed:access button:self.asked ? @"Open" : @"Allow"];
  [self.filesCard showAllowed:files button:self.filesTouched ? @"Open" : @"Allow"];
  if (self.primed && self.seam == 0 && ((access && !self.accessWasOn) || (files && !self.filesWasOn))) {
    [NSApp activateIgnoringOtherApps:YES];
    [self.window makeKeyAndOrderFront:nil];
    [self.guide close];
    self.dock = 0;
  }
  self.accessWasOn = access;
  self.filesWasOn = files;
  self.primed = YES;
  [self placeGuide];
}
/* The tour's row turns to Allowed by itself, so once the grant is on the guide's work is done:
 * bring Bao's window back and quit. Quit too when Settings closes, so the guide never floats alone. */
- (void)refreshGuide:(BOOL)granted {
  if (granted && self.seam == 0) {
    [self raiseBao];
    [NSApp terminate:nil];
    return;
  }
  if (NSIsEmptyRect(settingsFrame())) {
    self.settingsMisses += 1;
    /* 0.5 s ticks: 20 s for Settings to open, 2 s once it has shown. */
    if (self.settingsMisses >= (self.settingsSeen ? 4 : 40)) [NSApp terminate:nil];
    return;
  }
  self.settingsSeen = YES;
  self.settingsMisses = 0;
  [self placeGuide];
}
/* Bao's own window, the app with this bundle id that is not this copy. */
- (void)raiseBao {
  NSString *bundle = NSBundle.mainBundle.bundleIdentifier;
  if (bundle.length == 0) return;
  for (NSRunningApplication *app in [NSRunningApplication runningApplicationsWithBundleIdentifier:bundle]) {
    if (app.processIdentifier == getpid() || app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
    [app activateWithOptions:0];
  }
}
- (void)openGuideFrom:(NSRect)button {
  self.settingsSeen = NO;
  self.settingsMisses = 0;
  [self land];
  NSRect bao = frontWindowOf(@[@"Bao"]);
  BOOL flies = self.dock == 1 && !NSIsEmptyRect(button) && !NSIsEmptyRect(bao) && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  if (flies) {
    self.takeoff = NSMakePoint(NSMinX(bao) + NSMidX(button), NSMaxY(bao) - NSMidY(button));
    self.settledOver = NSZeroRect;
    self.flight = [NSTimer scheduledTimerWithTimeInterval:0.1 target:self selector:@selector(awaitSettings:) userInfo:nil repeats:YES];
  }
  if (self.dock == 2) [self allowFiles:nil];
  else [self allowAccessibility:nil];
}
/* Takes off once Settings' window has stopped moving, so its opening does not hide the flight. */
- (void)awaitSettings:(NSTimer *)timer {
  NSRect settings = settingsFrame();
  BOOL settled = !NSIsEmptyRect(settings) && NSEqualRects(settings, self.settledOver);
  self.settledOver = settings;
  if (!settled) return;
  [timer invalidate];
  [self placeGuide];
  self.flyer = [self floatingPanel:NSZeroRect];
  self.flyer.level = self.guide.level + 1;
  self.flyer.ignoresMouseEvents = YES;
  self.flyer.hasShadow = NO;
  BaoFlyingIcon *icon = [BaoFlyingIcon new];
  icon.appPath = self.appPath;
  self.flyer.contentView = icon;
  [self flyFor:0];
  [self.flyer orderFront:nil];
  /* After the first draw, which reads the icon from disk, so the flight does not skip its start. */
  NSDate *start = NSDate.date;
  self.flight = [NSTimer scheduledTimerWithTimeInterval:1.0 / 60 repeats:YES block:^(NSTimer *tick) {
    (void)tick;
    [self flyFor:-start.timeIntervalSinceNow];
  }];
}
- (void)flyFor:(NSTimeInterval)seconds {
  BaoGuideView *view = (BaoGuideView *)self.guide.contentView;
  if (seconds < kFlightSeconds) {
    NSRect target = [self.guide convertRectToScreen:[view convertRect:[view iconRect] toView:nil]];
    NSRect icon = flightRect(self.takeoff, target, seconds / kFlightSeconds);
    [self.flyer setFrame:NSInsetRect(icon, -kFlyingShadow, -kFlyingShadow) display:YES];
    return;
  }
  view.iconAway = NO;
  view.textAlpha = MIN(1, (seconds - kFlightSeconds) / kTextFadeSeconds);
  [view display];
  [self.flyer orderOut:nil];
  if (view.textAlpha >= 1) [self land];
}
- (void)land {
  [self.flight invalidate];
  self.flight = nil;
  [self.flyer orderOut:nil];
  self.flyer = nil;
}
- (void)allowAccessibility:(id)sender {
  /* Checking the grant puts Bao in the pane's list, switched off (macOS 27.2). No macOS prompt: that one
   * would open as well as the pane, and the pane would cover it, left with no answer. */
  self.asked = YES;
  if (self.seam == 0) AXIsProcessTrusted();
  [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:kAccessibilityURL]];
  self.dock = 1;
  [self showGuide];
  [self refresh];
}
- (void)allowFiles:(id)sender {
  if (!self.filesTouched && self.seam == 0) {
    self.filesTouched = YES;
    DIR *dir = opendir(chromeFolder().fileSystemRepresentation);
    if (dir) closedir(dir);
  }
  [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:kFilesURL]];
  self.dock = 2;
  [self showGuide];
  [self refresh];
}
- (NSPanel *)floatingPanel:(NSRect)frame {
  NSPanel *panel = [[NSPanel alloc] initWithContentRect:frame styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
  panel.releasedWhenClosed = NO;
  panel.level = NSFloatingWindowLevel;
  panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorTransient;
  panel.hidesOnDeactivate = NO;
  panel.floatingPanel = YES;
  panel.opaque = NO;
  panel.backgroundColor = NSColor.clearColor;
  panel.movable = NO;
  return panel;
}
- (void)showGuide {
  if (!self.guide) {
    self.guide = [self floatingPanel:NSMakeRect(0, 0, 480, 120)];
    self.guide.hasShadow = YES;
    BaoGuideView *view = [[BaoGuideView alloc] initWithFrame:NSMakeRect(0, 0, 480, 120)];
    self.guide.contentView = view;
  }
  BaoGuideView *view = (BaoGuideView *)self.guide.contentView;
  view.line = self.dock == 2 ? kFilesLine : kDragLine;
  view.draggable = self.dock == 1;
  view.iconAway = self.flight != nil;
  view.textAlpha = view.iconAway ? 0 : 1;
  NSRect frame = self.guide.frame;
  frame.size.height = [self guideHeight];
  [self.guide setFrame:frame display:NO];
  view.appPath = self.appPath;
  view.toolTip = view.draggable ? @"Drag Bao into the list" : nil;
  [self.guide invalidateCursorRectsForView:view];
  [view setNeedsDisplay:YES];
  [self placeGuide];
}
- (CGFloat)guideHeight {
  return kGuideLineBand + (self.dock == 1 ? kGuideTileHeight + kGuideInset : 0);
}
- (void)placeGuide {
  if (!self.guide || self.dock == 0) return;
  NSRect settings = settingsFrame();
  if (NSIsEmptyRect(settings)) return;
  [self.guide setFrame:guideFrame(settings, [self guideHeight]) display:YES];
  [self.guide invalidateShadow];
  [self.guide orderFront:nil];
}
- (void)focus:(NSNotification *)note {
  if (self.guideOnly) {
    int dock = [note.userInfo[@"dock"] intValue];
    if ([note.userInfo[@"guide"] boolValue] && dock) {
      self.dock = dock;
      [self openGuideFrom:NSRectFromString(note.userInfo[@"from"])];
      return;
    }
    /* Settings or bao setup asked for the whole window. */
    self.guideOnly = NO;
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
  }
  if (self.window.miniaturized) [self.window deminiaturize:nil];
  [NSApp activateIgnoringOtherApps:YES];
  [self.window makeKeyAndOrderFront:nil];
  [self.window orderFrontRegardless];
}
- (void)windowWillClose:(NSNotification *)note {
  [self.timer invalidate];
  [self.guide close];
  [NSApp terminate:nil];
}
/* The guide alone quits in refreshGuide. AppKit does not count its card as a window, so the flying icon going away
 * would end it here. */
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return !self.guideOnly; }
- (void)writeShot:(NSString *)path view:(NSView *)view {
  if (!view || path.length == 0) return;
  NSRect bounds = view.bounds;
  if (NSIsEmptyRect(bounds)) return;
  [view display];
  NSBitmapImageRep *rep = [view bitmapImageRepForCachingDisplayInRect:bounds];
  if (!rep) return;
  [view cacheDisplayInRect:bounds toBitmapImageRep:rep];
  NSData *png = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
  [png writeToFile:path atomically:YES];
}
- (void)captureShot:(NSTimer *)timer {
  NSString *base = self.shotPath;
  NSView *frame = self.window.contentView.superview ?: self.window.contentView;
  [self writeShot:base view:frame];
  if (self.guide) [self writeShot:[[base stringByDeletingPathExtension] stringByAppendingString:@"-guide.png"] view:self.guide.contentView];
  NSRect settings = settingsFrame();
  NSString *note = [NSString stringWithFormat:@"guide %@\nsettings %@\n", NSStringFromRect(self.guide.frame), NSStringFromRect(settings)];
  [note writeToFile:[[base stringByDeletingPathExtension] stringByAppendingString:@".txt"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
  [NSApp terminate:nil];
}
@end

static NSRect buttonRect(const char *from) {
  double x, y, w, h;
  return from && sscanf(from, "%lf,%lf,%lf,%lf", &x, &y, &w, &h) == 4 ? NSMakeRect(x, y, w, h) : NSZeroRect;
}

int bao_permissions_show(const BaoPermissionsOpts *opts) {
  if (opts->check) return printCheck();
  if (!windowServer()) {
    printf("%s\n", kHeadless.UTF8String);
    fflush(stdout);
    return 0;
  }
  if (!opts->shot && !claimWindow()) {
    [NSDistributedNotificationCenter.defaultCenter postNotificationName:kFocusNote object:nil userInfo:@{@"dock": @(opts->dock), @"guide": @(opts->guide != 0), @"from": NSStringFromRect(buttonRect(opts->from))} deliverImmediately:YES];
    printf("%s\n", kAlreadyOpen.UTF8String);
    fflush(stdout);
    return 0;
  }
  @autoreleasepool {
    NSApplication *app = NSApplication.sharedApplication;
    if (opts->appearance == 1) app.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
    if (opts->appearance == 2) app.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    BaoPermissions *controller = [BaoPermissions new];
    controller.seam = opts->seam;
    controller.dock = opts->dock;
    controller.guideOnly = opts->guide && opts->dock;
    controller.appPath = bundlePath();
    app.delegate = controller;
    [NSDistributedNotificationCenter.defaultCenter addObserver:controller selector:@selector(focus:) name:kFocusNote object:nil suspensionBehavior:NSNotificationSuspensionBehaviorDeliverImmediately];
    /* The guide alone needs no Dock icon: Bao's window already has one. */
    [app setActivationPolicy:controller.guideOnly ? NSApplicationActivationPolicyAccessory : NSApplicationActivationPolicyRegular];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 560, 280) styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable backing:NSBackingStoreBuffered defer:NO];
    window.title = @"Bao";
    window.delegate = controller;
    window.restorable = NO;
    window.backgroundColor = NSColor.windowBackgroundColor;
    controller.window = window;
    BaoCard *access = [[BaoCard alloc] initWithTitle:kAccessibilityTitle purpose:kAccessibilityPurpose];
    BaoCard *files = [[BaoCard alloc] initWithTitle:kFilesTitle purpose:kFilesPurpose];
    CGFloat cardWidth = 520;
    CGFloat accessHeight = [access fittedHeightForWidth:cardWidth];
    CGFloat filesHeight = [files fittedHeightForWidth:cardWidth];
    CGFloat gap = 12;
    CGFloat margin = 20;
    files.frame = NSMakeRect(margin, margin, cardWidth, filesHeight);
    access.frame = NSMakeRect(margin, margin + filesHeight + gap, cardWidth, accessHeight);
    [window setContentSize:NSMakeSize(cardWidth + margin * 2, margin + filesHeight + gap + accessHeight + margin)];
    access.action.target = controller;
    access.action.action = @selector(allowAccessibility:);
    files.action.target = controller;
    files.action.action = @selector(allowFiles:);
    access.action.keyEquivalent = @"\r";
    controller.accessibilityCard = access;
    controller.filesCard = files;
    [window.contentView addSubview:access];
    [window.contentView addSubview:files];
    [window center];
    if (controller.guideOnly) {
      [controller openGuideFrom:buttonRect(opts->from)];
    } else {
      [controller refresh];
      [app activateIgnoringOtherApps:YES];
      [window makeKeyAndOrderFront:nil];
    }
    if (opts->dock && !controller.guideOnly) {
      NSString *url = opts->dock == 2 ? kFilesURL : kAccessibilityURL;
      [NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:url]];
      [controller showGuide];
    }
    controller.timer = [NSTimer scheduledTimerWithTimeInterval:0.5 target:controller selector:@selector(refresh) userInfo:nil repeats:YES];
    if (opts->shot) {
      controller.shotPath = [NSString stringWithUTF8String:opts->shot];
      [NSTimer scheduledTimerWithTimeInterval:2.0 target:controller selector:@selector(captureShot:) userInfo:nil repeats:NO];
    }
    [app run];
  }
  return 0;
}
