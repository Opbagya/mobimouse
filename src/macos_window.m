#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

extern void mobimouse_on_ready(void);
extern void mobimouse_on_close(void);

@interface MobiMouseAppDelegate : NSObject <NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate>
@property (nonatomic, strong) NSWindow *window;
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, copy) NSString *targetUrl;
@property (nonatomic, assign) BOOL closingNotified;
@end

static MobiMouseAppDelegate *gDelegate = nil;

@implementation MobiMouseAppDelegate

- (void)notifyCloseOnce {
    if (!self.closingNotified) {
        self.closingNotified = YES;
        mobimouse_on_close();
    }
}

- (void)setupMenus {
    NSMenu *menubar = [[NSMenu alloc] init];
    NSMenuItem *appMenuItem = [[NSMenuItem alloc] init];
    [menubar addItem:appMenuItem];
    [NSApp setMainMenu:menubar];

    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"MobiMouse"];
    NSMenuItem *closeItem = [[NSMenuItem alloc] initWithTitle:@"Close Window"
                                                       action:@selector(performClose:)
                                                keyEquivalent:@"w"];
    NSMenuItem *quitItem = [[NSMenuItem alloc] initWithTitle:@"Quit MobiMouse"
                                                      action:@selector(terminate:)
                                               keyEquivalent:@"q"];
    [appMenu addItem:closeItem];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItem:quitItem];
    [appMenuItem setSubmenu:appMenu];

    // Standard Edit menu so Cmd+C / Cmd+V / Cmd+A work cleanly inside the window
    NSMenuItem *editMenuItem = [[NSMenuItem alloc] init];
    [menubar addItem:editMenuItem];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"Edit"];
    [editMenu addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
    [editMenuItem setSubmenu:editMenu];
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    (void)notification;
    [self setupMenus];
    mobimouse_on_ready();

    NSRect frame = NSMakeRect(0, 0, 1020, 760);
    NSUInteger style = NSWindowStyleMaskTitled |
                       NSWindowStyleMaskClosable |
                       NSWindowStyleMaskMiniaturizable |
                       NSWindowStyleMaskResizable;
    self.window = [[NSWindow alloc] initWithContentRect:frame
                                              styleMask:style
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
    [self.window setTitle:@"MobiMouse"];
    [self.window setMinSize:NSMakeSize(520, 480)];
    [self.window setBackgroundColor:[NSColor colorWithSRGBRed:0.969 green:0.969 blue:0.957 alpha:1.0]];
    [self.window center];
    [self.window setDelegate:self];

    WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
    self.webView = [[WKWebView alloc] initWithFrame:[[self.window contentView] bounds] configuration:cfg];
    [self.webView setAutoresizingMask:(NSViewWidthSizable | NSViewHeightSizable)];
    [self.webView setNavigationDelegate:self];
    [self.webView setUIDelegate:self];
    [[self.window contentView] addSubview:self.webView];

    NSURL *url = [NSURL URLWithString:self.targetUrl ?: @"http://127.0.0.1:8787/"];
    [self.webView loadRequest:[NSURLRequest requestWithURL:url]];

    [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    (void)sender;
    (void)flag;
    if (self.window) {
        [self.window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
    }
    return YES;
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    (void)sender;
    return YES;
}

- (void)windowWillClose:(NSNotification *)notification {
    (void)notification;
    [self notifyCloseOnce];
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    (void)notification;
    [self notifyCloseOnce];
}

- (void)webView:(WKWebView *)webView
decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    (void)webView;
    NSURL *url = navigationAction.request.URL;
    NSString *host = url.host ?: @"";
    if ([host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"]) {
        decisionHandler(WKNavigationActionPolicyAllow);
    } else {
        if (url) [[NSWorkspace sharedWorkspace] openURL:url];
        decisionHandler(WKNavigationActionPolicyCancel);
    }
}

- (WKWebView *)webView:(WKWebView *)webView
createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
   forNavigationAction:(WKNavigationAction *)navigationAction
        windowFeatures:(WKWindowFeatures *)windowFeatures {
    (void)webView;
    (void)configuration;
    (void)windowFeatures;
    NSURL *url = navigationAction.request.URL;
    if (url) [[NSWorkspace sharedWorkspace] openURL:url];
    return nil;
}

@end

void mobimouse_run_macos_window(const char *url_utf8) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        MobiMouseAppDelegate *delegate = [[MobiMouseAppDelegate alloc] init];
        delegate.targetUrl = url_utf8 ? [NSString stringWithUTF8String:url_utf8] : @"http://127.0.0.1:8787/";
        gDelegate = delegate;
        [app setDelegate:delegate];
        [app run];
    }
}

void mobimouse_focus_macos_window(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (gDelegate && gDelegate.window) {
            [gDelegate.window makeKeyAndOrderFront:nil];
            [NSApp activateIgnoringOtherApps:YES];
        }
    });
}
