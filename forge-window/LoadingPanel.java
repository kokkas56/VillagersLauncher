package net.minecraftforge.fml.earlydisplay;

import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.InputStream;
import javax.imageio.ImageIO;
import javax.swing.*;
import net.minecraftforge.fml.loading.progress.StartupNotificationManager;
import org.lwjgl.glfw.GLFW;

// Forge scans mods on the GLFW owner thread. Keep that window hidden until
// Minecraft takes the context. Swing owns its own native Windows event loop.
public final class LoadingPanel extends JPanel {
    private static JFrame frame;
    private static Timer timer;
    private final BufferedImage atlas;
    private final long started = System.nanoTime();
    private final Font font;
    private final Thread owner;

    private LoadingPanel(Thread owner) throws Exception {
        this.owner = owner;
        try (InputStream in = LoadingPanel.class.getResourceAsStream("/forge_anvil.png")) {
            atlas = ImageIO.read(in);
            if (atlas == null) throw new IllegalStateException("Missing orbit texture");
        }
        try (InputStream in = LoadingPanel.class.getResourceAsStream("/Monocraft.ttf")) {
            font = Font.createFont(Font.TRUETYPE_FONT, in);
        }
        setPreferredSize(new Dimension(800, 450));
    }

    private static void create(Thread owner) {
        try {
            var panel = new LoadingPanel(owner);
            frame = new JFrame("NotYourSpace  ·  Forge 1.20.1");
            frame.setDefaultCloseOperation(JFrame.HIDE_ON_CLOSE);
            frame.setIconImage(panel.atlas.getSubimage(0,576,128,128));
            frame.setContentPane(panel);
            frame.pack();
            frame.setMinimumSize(new Dimension(400,260));
            frame.setLocationRelativeTo(null);
            frame.setVisible(true);
            timer = new Timer(54, e -> {
                if (!panel.owner.isAlive()) disposePanel();
                else if (panel.isShowing()) panel.repaint();
            });
            timer.start();
        } catch (Exception | LinkageError ex) {
            disposePanel();
            System.err.println("NotYourSpace splash: " + ex);
        }
    }

    public static void showEarly(long window) {
        if (System.getProperty("os.name","").startsWith("Windows") &&
                !Boolean.getBoolean("nys.originalSplash") && !GraphicsEnvironment.isHeadless()) {
            try {
                Thread owner = Thread.currentThread();
                EventQueue.invokeAndWait(() -> create(owner));
                if (frame != null) return;
            } catch (Exception | LinkageError ex) {
                System.err.println("NotYourSpace splash unavailable: " + ex);
            }
        }
        GLFW.glfwShowWindow(window);
    }

    private static void disposePanel() {
        if (timer != null) timer.stop();
        if (frame != null) frame.dispose();
        timer = null;
        frame = null;
    }

    public static void handoff(long window) {
        if (frame == null) return;
        GLFW.glfwShowWindow(window);
        EventQueue.invokeLater(LoadingPanel::disposePanel);
    }

    @Override protected void paintComponent(Graphics graphics) {
        Graphics2D g = (Graphics2D)graphics.create();
        try {
            int w=getWidth(), h=getHeight();
            long ms=(System.nanoTime()-started)/1_000_000;
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
            g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
            g.drawImage(atlas,0,0,w,h,0,0,1024,576,null);
            int i=(int)(ms/54%64), x=i%8*128, y=576+i/8*128;
            int r=Math.min(w/6,h/5), cx=w/2, cy=h*36/100;
            g.drawImage(atlas,cx-r,cy-r,cx+r,cy+r,x+1,y+1,x+127,y+127,null);

            String label="Forge 1.20.1";
            int percent=-1;
            for (var meter : StartupNotificationManager.getCurrentProgress()) {
                if (meter.label()!=null) label=meter.label().getText();
                if (meter.steps()>0) {
                    percent=Math.max(0,Math.min(100,(int)(meter.progress()*100)));
                    break;
                }
            }
            int width=Math.min(w-56,Math.max(330,w*58/100)), left=(w-width)/2, top=h*68/100;
            int size=Math.min(24,Math.max(12,h/29));
            g.setFont(font.deriveFont((float)size));
            var metrics=g.getFontMetrics();
            String status=percent>=0 ? percent+"%" : String.format("%d:%02d",ms/60000,ms/1000%60);
            int right=left+width-metrics.stringWidth(status);
            g.setColor(Color.WHITE);
            g.drawString(status,right,top);
            g.clipRect(left,0,right-left-12,h);
            g.drawString(label,left,top);
            g.setClip(null);
            int bar=top+size, bh=Math.max(6,size/2);
            g.setColor(new Color(255,255,255,65));
            g.fillRoundRect(left,bar,width,bh,bh,bh);
            int len=percent>=0 ? width*percent/100 : width/6;
            int dx=percent>=0 ? 0 : (int)((width-len)*(.5-.5*Math.cos(ms/440.0)));
            g.setColor(new Color(115,230,255));
            g.fillRoundRect(left+dx,bar,len,bh,bh,bh);
            var rt=Runtime.getRuntime();
            String mem=(rt.totalMemory()-rt.freeMemory())/1048576+" / "+rt.maxMemory()/1048576+" MB";
            g.setFont(font.deriveFont(Math.max(10f,size*.8f)));
            g.setColor(Color.WHITE);
            g.drawString(mem,(w-g.getFontMetrics().stringWidth(mem))/2,h/10);
        } finally { g.dispose(); }
    }
}
