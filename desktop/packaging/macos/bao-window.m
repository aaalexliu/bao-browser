#import "bao-window.h"
#import "bao-notify.h"
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <WebKit/WebKit.h>

#include <errno.h>
#include <signal.h>
#include <sys/wait.h>
#include <unistd.h>

/* What the starting thread has so far. Its pid moves to the window once the page loads. */
static BaoServer starting;

static const NSSize kAppSize = {1200, 800};
static const NSSize kTourSize = {720, 700};
static const NSSize kDragStrip = {212, 52};
static const CGFloat kSetupIcon = 108;
static NSString *const kTourLeft = @"BaoTourLeft";

@interface BaoTitlebar : NSView
@end
@implementation BaoTitlebar
- (BOOL)acceptsFirstMouse:(NSEvent *)event {
    (void)event;
    return YES;
}
- (void)mouseDown:(NSEvent *)event {
    if (event.clickCount == 2) {
        NSString *action = [NSUserDefaults.standardUserDefaults stringForKey:@"AppleActionOnDoubleClick"];
        if ([action isEqualToString:@"Minimize"]) [self.window miniaturize:nil];
        else if (![action isEqualToString:@"None"]) [self.window zoom:nil];
    } else [self.window performWindowDragWithEvent:event];
}
@end

@interface BaoSetupBar : NSView
@end
@implementation BaoSetupBar
- (instancetype)init {
    self = [super initWithFrame:NSZeroRect];
    if (!self) return nil;
    self.wantsLayer = YES;
    self.layer.backgroundColor = [NSColor colorWithWhite:0 alpha:0.1].CGColor;
    self.layer.cornerRadius = 2;
    self.layer.masksToBounds = YES;
    CALayer *runner = [CALayer layer];
    runner.backgroundColor = [NSColor colorWithSRGBRed:0.725 green:0.322 blue:0.039 alpha:1].CGColor;
    runner.cornerRadius = 2;
    runner.frame = CGRectMake(66, 0, 68, 4);
    [self.layer addSublayer:runner];
    BOOL still = NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    CABasicAnimation *move = [CABasicAnimation animationWithKeyPath:still ? @"opacity" : @"position.x"];
    move.fromValue = still ? @1 : @34;
    move.toValue = still ? @0.4 : @166;
    move.duration = 0.9;
    move.autoreverses = YES;
    move.repeatCount = HUGE_VALF;
    move.removedOnCompletion = NO;
    move.timingFunction = [CAMediaTimingFunction functionWithName:kCAMediaTimingFunctionEaseInEaseOut];
    [runner addAnimation:move forKey:@"wait"];
    return self;
}
- (NSSize)intrinsicContentSize { return NSMakeSize(200, 4); }
@end

/* The tour's first page puts the same icon and title in the same place, so the two read as one screen. */
@interface BaoSetupView : NSView
@end
@implementation BaoSetupView
- (instancetype)initWithFrame:(NSRect)frame touring:(BOOL)touring {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    self.wantsLayer = YES;
    self.layer.backgroundColor = NSColor.whiteColor.CGColor;
    self.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    NSImageView *icon = [NSImageView new];
    /* From the bundle, not the workspace, which draws a blank tile until macOS has read a new app's icon. */
    icon.image = [NSBundle.mainBundle imageForResource:@"AppIcon"];
    icon.imageScaling = NSImageScaleProportionallyUpOrDown;
    icon.accessibilityElement = NO;
    NSTextField *title = [NSTextField labelWithString:@"Setting up Bao"];
    title.font = [NSFont systemFontOfSize:26 weight:NSFontWeightSemibold];
    NSTextField *doing = [NSTextField labelWithString:@"Starting Bao's local server…"];
    doing.font = [NSFont systemFontOfSize:15];
    doing.textColor = [NSColor colorWithSRGBRed:0.431 green:0.431 blue:0.451 alpha:1];
    BaoSetupBar *bar = [BaoSetupBar new];
    for (NSView *view in @[icon, title, doing, bar]) {
        view.translatesAutoresizingMaskIntoConstraints = NO;
        [self addSubview:view];
        [view.centerXAnchor constraintEqualToAnchor:self.centerXAnchor].active = YES;
    }
    [NSLayoutConstraint activateConstraints:@[
        [icon.widthAnchor constraintEqualToConstant:kSetupIcon],
        [icon.heightAnchor constraintEqualToConstant:kSetupIcon],
        touring ? [icon.centerYAnchor constraintEqualToAnchor:self.topAnchor constant:107]
                : [icon.centerYAnchor constraintEqualToAnchor:self.centerYAnchor constant:-110],
        [title.centerYAnchor constraintEqualToAnchor:icon.centerYAnchor constant:88],
        [doing.topAnchor constraintEqualToAnchor:title.bottomAnchor constant:12],
        [bar.topAnchor constraintEqualToAnchor:doing.bottomAnchor constant:24],
    ]];
    return self;
}
@end

@interface BaoDownload : NSObject
@property(nonatomic, strong) NSURL *destination;
@property(nonatomic, strong) NSURL *directory;
@property(nonatomic, strong) NSURL *file;
@property(nonatomic) BOOL replaceExisting;
@end
@implementation BaoDownload
@end

@interface BaoWindow : NSObject <NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler>
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) WKWebView *webView;
@property(nonatomic, strong) BaoTitlebar *titlebar;
@property(nonatomic, strong) BaoSetupView *setup;
@property(nonatomic, strong) NSMutableArray<NSURL *> *linksBeforeServer;
@property(nonatomic) BOOL touring;
@property(nonatomic) NSSize sizeOutsideTour;
@property(nonatomic) BOOL resizeAfterFullScreen;
@property(nonatomic, strong) NSURL *serverURL;
@property(nonatomic) pid_t serverPid;
@property(nonatomic, strong) NSMapTable<WKDownload *, BaoDownload *> *downloads;
- (void)openServer:(NSURL *)url pid:(pid_t)pid;
- (void)showWindow:(id)sender;
- (void)stopServer;
@end

@implementation BaoWindow

- (instancetype)init {
    self = [super init];
    if (!self) return nil;
    _serverPid = -1;
    _linksBeforeServer = [NSMutableArray new];
    _downloads = [NSMapTable strongToStrongObjectsMapTable];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    // Persist UI preferences in Bao's WebKit store, not Safari or a task profile.
    config.websiteDataStore = WKWebsiteDataStore.defaultDataStore;
    [config.userContentController addUserScript:[[WKUserScript alloc]
        initWithSource:@"document.documentElement.dataset.baoNative = 'true'"
        injectionTime:WKUserScriptInjectionTimeAtDocumentStart forMainFrameOnly:YES]];
    [config.userContentController addScriptMessageHandler:self name:@"baoView"];
    _touring = ![NSUserDefaults.standardUserDefaults boolForKey:kTourLeft];
    _sizeOutsideTour = kAppSize;
    NSSize size = _touring ? kTourSize : kAppSize;
    _webView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, size.width, size.height) configuration:config];
    _webView.navigationDelegate = self;
    _webView.UIDelegate = self;
    _window = [[NSWindow alloc] initWithContentRect:_webView.frame
                                        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                  NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable |
                                                  NSWindowStyleMaskFullSizeContentView
                                          backing:NSBackingStoreBuffered defer:NO];
    _window.delegate = self;
    _window.title = @"Bao";
    _window.titleVisibility = NSWindowTitleHidden;
    _window.titlebarAppearsTransparent = YES;
    _window.titlebarSeparatorStyle = NSTitlebarSeparatorStyleNone;
    _window.minSize = NSMakeSize(720, 600);
    _window.releasedWhenClosed = NO;
    NSView *content = [[NSView alloc] initWithFrame:_webView.frame];
    _webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [content addSubview:_webView];
    _setup = [[BaoSetupView alloc] initWithFrame:content.bounds touring:_touring];
    [content addSubview:_setup];
    _titlebar = [BaoTitlebar new];
    [content addSubview:_titlebar];
    [self placeDragStripIn:content];
    _window.contentView = content;
    [_window center];
    return self;
}

- (void)openServer:(NSURL *)url pid:(pid_t)pid {
    self.serverURL = url;
    self.serverPid = pid;
    [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
    NSArray<NSURL *> *links = self.linksBeforeServer.copy;
    [self.linksBeforeServer removeAllObjects];
    if (links.count) [self application:NSApp openURLs:links];
}

- (void)showPage {
    BaoSetupView *setup = self.setup;
    if (!setup) return;
    self.setup = nil;
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
        context.duration = 0.2;
        setup.animator.alphaValue = 0;
    } completionHandler:^{ [setup removeFromSuperview]; }];
}

- (void)placeDragStripIn:(NSView *)content {
    NSSize size = content.bounds.size;
    self.titlebar.frame = NSMakeRect(0, size.height - kDragStrip.height, self.touring ? size.width : kDragStrip.width, kDragStrip.height);
    self.titlebar.autoresizingMask = NSViewMinYMargin | (self.touring ? NSViewWidthSizable : 0);
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    (void)controller;
    if (!message.frameInfo.mainFrame || ![self isLocalURL:message.frameInfo.request.URL]) return;
    [self showTour:[message.body isEqual:@"tour"]];
    [self showPage];
}

- (void)showTour:(BOOL)touring {
    [NSUserDefaults.standardUserDefaults setBool:!touring forKey:kTourLeft];
    if (touring == self.touring) return;
    self.touring = touring;
    [self placeDragStripIn:self.window.contentView];
    self.resizeAfterFullScreen = (self.window.styleMask & NSWindowStyleMaskFullScreen) != 0;
    if (self.resizeAfterFullScreen) return;
    if (touring) self.sizeOutsideTour = self.window.frame.size;
    [self resizeAroundCenter:touring ? kTourSize : self.sizeOutsideTour];
}

- (void)resizeAroundCenter:(NSSize)size {
    NSRect now = self.window.frame;
    NSRect screen = (self.window.screen ?: NSScreen.mainScreen).visibleFrame;
    if (!NSIsEmptyRect(screen)) size = NSMakeSize(MIN(size.width, NSWidth(screen)), MIN(size.height, NSHeight(screen)));
    NSRect next = NSMakeRect(NSMidX(now) - size.width / 2, NSMidY(now) - size.height / 2, size.width, size.height);
    if (!NSIsEmptyRect(screen)) {
        next.origin.x = MAX(NSMinX(screen), MIN(next.origin.x, NSMaxX(screen) - size.width));
        next.origin.y = MAX(NSMinY(screen), MIN(next.origin.y, NSMaxY(screen) - size.height));
    }
    BOOL animate = self.window.visible && !NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
    [self.window setFrame:NSIntegralRect(next) display:YES animate:animate];
}

- (void)positionWindowButtons {
    if (self.window.styleMask & NSWindowStyleMaskFullScreen) return;
    NSUInteger index = 0;
    for (NSNumber *kind in @[@(NSWindowCloseButton), @(NSWindowMiniaturizeButton), @(NSWindowZoomButton)]) {
        NSButton *button = [self.window standardWindowButton:kind.unsignedIntegerValue];
        NSUInteger position = index++;
        if (button.window != self.window) continue;
        NSPoint center = [button.superview convertPoint:NSMakePoint(24 + position * 20, self.window.contentView.bounds.size.height - 24)
                                              fromView:self.window.contentView];
        [button setFrameOrigin:NSMakePoint(center.x - button.frame.size.width / 2, center.y - button.frame.size.height / 2)];
    }
}

- (void)windowDidResize:(NSNotification *)notification {
    (void)notification;
    [self positionWindowButtons];
}

- (void)windowDidExitFullScreen:(NSNotification *)notification {
    (void)notification;
    if (self.resizeAfterFullScreen) {
        self.resizeAfterFullScreen = NO;
        [self resizeAroundCenter:self.touring ? kTourSize : self.sizeOutsideTour];
    }
    [self positionWindowButtons];
}

- (void)showWindow:(id)sender {
    (void)sender;
    [self.window deminiaturize:nil];
    [self.window makeKeyAndOrderFront:nil];
    [self.window displayIfNeeded];
    [self positionWindowButtons];
    [NSApp activateIgnoringOtherApps:YES];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
    (void)app;
    (void)visible;
    [self showWindow:nil];
    return NO;
}

- (void)application:(NSApplication *)app openURLs:(NSArray<NSURL *> *)urls {
    (void)app;
    for (NSURL *url in urls) {
        if (![url.scheme.lowercaseString isEqualToString:@"bao"]) continue;
        if ([url.host.lowercaseString isEqualToString:@"import"]) {
            [self showWindow:nil];
            continue;
        }
        if (!self.serverURL) {
            [self.linksBeforeServer addObject:url];
            continue;
        }
        NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:@"/api/open" relativeToURL:self.serverURL]];
        request.HTTPMethod = @"POST";
        request.timeoutInterval = 10;
        [request setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
        request.HTTPBody = [NSJSONSerialization dataWithJSONObject:@{@"link": url.absoluteString} options:0 error:NULL];
        [[NSURLSession.sharedSession dataTaskWithRequest:request completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            NSDictionary *result = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
            BOOL ok = !error && [(NSHTTPURLResponse *)response statusCode] == 200 && [result[@"ok"] boolValue];
            dispatch_async(dispatch_get_main_queue(), ^{
                [self showWindow:nil];
                if (!ok) {
                    NSString *message = error.localizedDescription ?: result[@"error"] ?: @"Try the link again.";
                    bao_show_alert("Bao could not open the link", message.UTF8String);
                }
            });
        }] resume];
    }
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    (void)notification;
    if (starting.pid > 0) self.serverPid = starting.pid;
    [self stopServer];
    bao_notify_stop();
}

- (void)stopServer {
    if (self.serverPid <= 0) return;
    pid_t pid = self.serverPid;
    self.serverPid = -1;
    kill(pid, SIGTERM);
    for (int i = 0; i < 40; i++) {
        pid_t done = waitpid(pid, NULL, WNOHANG);
        if (done == pid || (done < 0 && errno != EINTR)) return;
        usleep(50000);
    }
    kill(pid, SIGKILL);
    while (waitpid(pid, NULL, 0) < 0 && errno == EINTR) {}
}

- (BOOL)isLocalURL:(NSURL *)url {
    return url && [url.scheme isEqualToString:self.serverURL.scheme] &&
        [url.host isEqualToString:self.serverURL.host] && [url.port isEqual:self.serverURL.port] &&
        !url.user && !url.password;
}

- (BOOL)isLocalBlob:(NSURL *)url {
    return [url.scheme isEqualToString:@"blob"] &&
        [self isLocalURL:[NSURL URLWithString:[url.absoluteString substringFromIndex:5]]];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
       decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    NSURL *url = action.request.URL;
    BOOL local = [self isLocalURL:url];
    if (action.shouldPerformDownload && (local || [self isLocalBlob:url])) {
        decide(WKNavigationActionPolicyDownload);
        return;
    }
    if (local) {
        if (!action.targetFrame) {
            [webView loadRequest:action.request];
            decide(WKNavigationActionPolicyCancel);
        } else {
            decide(WKNavigationActionPolicyAllow);
        }
        return;
    }
    // A redirect or script must not open another app without a clicked link.
    if (action.navigationType == WKNavigationTypeLinkActivated &&
        [@[@"https", @"http", @"mailto", @"x-apple.systempreferences"] containsObject:url.scheme.lowercaseString]) {
        [NSWorkspace.sharedWorkspace openURL:url];
    }
    decide(WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response
       decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    (void)webView;
    decide(response.canShowMIMEType ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyDownload);
}

- (void)webView:(WKWebView *)webView navigationAction:(WKNavigationAction *)action didBecomeDownload:(WKDownload *)download {
    (void)webView;
    (void)action;
    download.delegate = self;
}

- (void)webView:(WKWebView *)webView navigationResponse:(WKNavigationResponse *)response didBecomeDownload:(WKDownload *)download {
    (void)webView;
    (void)response;
    download.delegate = self;
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
       suggestedFilename:(NSString *)filename completionHandler:(void (^)(NSURL *))complete {
    (void)response;
    NSSavePanel *panel = [NSSavePanel savePanel];
    panel.nameFieldStringValue = filename.lastPathComponent;
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        if (result != NSModalResponseOK) { complete(nil); return; }
        NSError *error = nil;
        BaoDownload *file = [self prepareDownloadAtURL:panel.URL error:&error];
        if (!file) { complete(nil); [self showFileError:error recovery:nil]; return; }
        [self.downloads setObject:file forKey:download];
        complete(file.file);
    }];
}

- (BaoDownload *)prepareDownloadAtURL:(NSURL *)destination error:(NSError **)error {
    NSFileManager *files = NSFileManager.defaultManager;
    NSURL *directory = [files URLForDirectory:NSItemReplacementDirectory inDomain:NSUserDomainMask
                           appropriateForURL:destination create:YES error:error];
    if (!directory) return nil;
    BaoDownload *file = [BaoDownload new];
    file.destination = destination;
    file.directory = directory;
    file.file = [directory URLByAppendingPathComponent:@"download"];
    file.replaceExisting = [files fileExistsAtPath:destination.path];
    return file;
}

- (void)downloadDidFinish:(WKDownload *)download {
    BaoDownload *file = [self.downloads objectForKey:download];
    if (!file) return;
    NSFileManager *files = NSFileManager.defaultManager;
    NSError *error = nil;
    // WebKit requires a new file. Replace the chosen file only after all bytes arrive.
    BOOL saved = file.replaceExisting
        ? [files replaceItemAtURL:file.destination withItemAtURL:file.file backupItemName:nil options:0 resultingItemURL:NULL error:&error]
        : [files moveItemAtURL:file.file toURL:file.destination error:&error];
    if (saved) [files removeItemAtURL:file.directory error:NULL];
    else [self showFileError:error recovery:file.file];
    [self.downloads removeObjectForKey:download];
}

- (void)showFileError:(NSError *)error recovery:(NSURL *)file {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Bao could not save the file";
    alert.informativeText = file
        ? [NSString stringWithFormat:@"%@\n\nThe downloaded file is at %@", error.localizedDescription, file.path]
        : error.localizedDescription;
    [alert beginSheetModalForWindow:self.window completionHandler:nil];
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData {
    (void)resumeData;
    BaoDownload *file = [self.downloads objectForKey:download];
    if (file) [NSFileManager.defaultManager removeItemAtURL:file.directory error:NULL];
    [self.downloads removeObjectForKey:download];
    if (error.code != NSURLErrorCancelled) [self showFileError:error recovery:nil];
}

- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
       initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))complete {
    (void)webView;
    (void)frame;
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseDirectories = parameters.allowsDirectories;
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        complete(result == NSModalResponseOK ? panel.URLs : nil);
    }];
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message
       initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))complete {
    (void)webView;
    (void)frame;
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Bao";
    alert.informativeText = message;
    [alert addButtonWithTitle:@"OK"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        (void)result;
        complete();
    }];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message
       initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))complete {
    (void)webView;
    (void)frame;
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Bao";
    alert.informativeText = message;
    [alert addButtonWithTitle:@"OK"];
    [alert addButtonWithTitle:@"Cancel"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        complete(result == NSAlertFirstButtonReturn);
    }];
}

- (void)webView:(WKWebView *)webView runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
       defaultText:(NSString *)text initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSString *))complete {
    (void)webView;
    (void)frame;
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Bao";
    alert.informativeText = prompt;
    NSTextField *input = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 320, 24)];
    input.stringValue = text ?: @"";
    alert.accessoryView = input;
    [alert addButtonWithTitle:@"OK"];
    [alert addButtonWithTitle:@"Cancel"];
    [alert.window setInitialFirstResponder:input];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        complete(result == NSAlertFirstButtonReturn ? input.stringValue : nil);
    }];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    [webView reload];
}

@end

static void install_menus(BaoWindow *owner) {
    NSMenu *bar = [NSMenu new];
    NSMenuItem *appItem = [NSMenuItem new];
    [bar addItem:appItem];
    NSMenu *app = [[NSMenu alloc] initWithTitle:@"Bao"];
    [app addItemWithTitle:@"About Bao" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [app addItem:NSMenuItem.separatorItem];
    [app addItemWithTitle:@"Hide Bao" action:@selector(hide:) keyEquivalent:@"h"];
    NSMenuItem *others = [app addItemWithTitle:@"Hide Others" action:@selector(hideOtherApplications:) keyEquivalent:@"h"];
    others.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [app addItemWithTitle:@"Show All" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [app addItem:NSMenuItem.separatorItem];
    [app addItemWithTitle:@"Quit Bao" action:@selector(terminate:) keyEquivalent:@"q"];
    appItem.submenu = app;

    NSMenuItem *editItem = [NSMenuItem new];
    [bar addItem:editItem];
    NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
    [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
    NSMenuItem *redo = [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"z"];
    redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [edit addItem:NSMenuItem.separatorItem];
    [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
    [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    editItem.submenu = edit;

    NSMenuItem *windowItem = [NSMenuItem new];
    [bar addItem:windowItem];
    NSMenu *window = [[NSMenu alloc] initWithTitle:@"Window"];
    [window addItemWithTitle:@"Minimize" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [window addItemWithTitle:@"Zoom" action:@selector(performZoom:) keyEquivalent:@""];
    [window addItemWithTitle:@"Close Window" action:@selector(performClose:) keyEquivalent:@"w"];
    NSMenuItem *show = [window addItemWithTitle:@"Show Bao" action:@selector(showWindow:) keyEquivalent:@"0"];
    show.target = owner;
    windowItem.submenu = window;
    NSApp.mainMenu = bar;
    NSApp.windowsMenu = window;
}

int bao_window_run(BaoStart (*start)(BaoServer *server)) {
    @autoreleasepool {
        NSApplication *app = NSApplication.sharedApplication;
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        BaoWindow *owner = [BaoWindow new];
        app.delegate = owner;
        install_menus(owner);
        [owner showWindow:nil];

        dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
        dispatch_source_set_timer(timer, DISPATCH_TIME_NOW, 400 * NSEC_PER_MSEC, 50 * NSEC_PER_MSEC);
        dispatch_source_set_event_handler(timer, ^{
            if (owner.serverPid <= 0) return;
            int status = 0;
            pid_t done = waitpid(owner.serverPid, &status, WNOHANG);
            if (done == 0 || (done < 0 && errno == EINTR)) return;
            owner.serverPid = -1;
            bao_show_alert("Bao stopped", "Bao's local server stopped. Quit Bao and open it again.");
            [app terminate:nil];
        });
        dispatch_resume(timer);
        signal(SIGTERM, SIG_IGN);
        signal(SIGINT, SIG_IGN);
        dispatch_source_t term = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
        dispatch_source_t interrupt = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGINT, 0, dispatch_get_main_queue());
        dispatch_source_set_event_handler(term, ^{ [app terminate:nil]; });
        dispatch_source_set_event_handler(interrupt, ^{ [app terminate:nil]; });
        dispatch_resume(term);
        dispatch_resume(interrupt);
        /* Not a dispatch queue: its threads block signals, and Node would inherit that. */
        [NSThread detachNewThreadWithBlock:^{
            BaoStart started = start(&starting);
            dispatch_async(dispatch_get_main_queue(), ^{
                if (started != BAO_STARTED) exit(started == BAO_OPEN_ELSEWHERE ? 0 : 1);
                bao_notify_start();
                [owner openServer:[NSURL URLWithString:[NSString stringWithUTF8String:starting.url]] pid:starting.pid];
                starting.pid = 0;
            });
        }];
        [app run];
        dispatch_source_cancel(timer);
        dispatch_source_cancel(term);
        dispatch_source_cancel(interrupt);
        [owner stopServer];
        bao_notify_stop();
        return 0;
    }
}
