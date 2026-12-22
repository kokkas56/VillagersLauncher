import java.awt.*;
import java.awt.geom.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.*;
import javax.imageio.ImageIO;

class SpaceIcon {
 static Color c(int v){return new Color(v);}
 static byte[] draw(int size)throws Exception {
  BufferedImage im=new BufferedImage(size,size,2);
  Graphics2D g=im.createGraphics();
  g.setRenderingHint(RenderingHints.KEY_ANTIALIASING,RenderingHints.VALUE_ANTIALIAS_ON);
  g.scale(size/512.,size/512.);
  g.setPaint(new GradientPaint(75,35,c(0x203965),335,460,c(0x080e29)));
  g.fillRoundRect(12,12,488,488,138,138);
  g.setStroke(new BasicStroke(7));
  g.setColor(c(0x436196));g.drawRoundRect(14,14,484,484,136,136);
  for(int[] s:new int[][]{{105,109,35},{408,392,25},{325,62,12},{61,228,9},{198,451,10}}){
   g.setColor(c(0xffedb5));int r=s[2];g.translate(s[0],s[1]);
   g.fillPolygon(new int[]{0,r/4,r,r/4,0,-r/4,-r,-r/4},new int[]{-r,-r/4,0,r/4,r,r/4,0,-r/4},8);g.translate(-s[0],-s[1]);
  }
  g.rotate(-0.56,256,256);
  g.setStroke(new BasicStroke(26));
  g.setColor(c(0xf79c34));g.drawOval(24,181,464,150);
  g.setPaint(new RadialGradientPaint(221,164,258,new float[]{0,.44f,.67f,1},new Color[]{c(0xc7ffff),c(0x36deee),c(0x1471ce),c(0x202361)}));
  g.fillOval(99,99,314,314);
  g.setColor(c(0x97ffff));g.setStroke(new BasicStroke(9));g.drawArc(103,103,306,306,18,161);
  g.setColor(c(0x082348));g.setStroke(new BasicStroke(29));g.drawArc(24,193,464,158,230,80);
  g.setPaint(new GradientPaint(127,329,c(0xff9a22),359,247,c(0xfff29f)));
  g.drawArc(24,181,464,150,180,180);
  g.setColor(c(0xfff4b4));g.setStroke(new BasicStroke(6));g.drawArc(24,172,464,150,195,152);
  g.dispose();ByteArrayOutputStream data=new ByteArrayOutputStream();ImageIO.write(im,"png",data);return data.toByteArray();
 }
 public static void main(String[] args)throws Exception {
  for(String name:new String[]{"public/icon.png","build/icon.png"})try(FileOutputStream f=new FileOutputStream(name)){f.write(draw(512));}
  int[] dims={16,24,32,48,64,128,256};
  ByteBuffer b=ByteBuffer.allocate(500000).order(ByteOrder.LITTLE_ENDIAN);
  b.putShort((short)0).putShort((short)1).putShort((short)dims.length);
  int pos=6+16*dims.length;
  for(int n:dims){byte[] png=draw(n);b.put((byte)n).put((byte)n).putShort((short)0).putShort((short)1).putShort((short)32).putInt(png.length).putInt(pos);
   b.duplicate().position(pos).put(png);pos+=png.length;}
  try(FileOutputStream f=new FileOutputStream("build/icon.ico")){f.write(b.array(),0,pos);}
 }
}
