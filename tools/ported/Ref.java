// The reference for the ported stemmers in src/ported/, run by tools/vendor-ported.mjs.
//
//   java Ref LANG < words   prints "word<TAB>tokens" for each line: the line through Lucene's analyzer for LANG
//                           (bg bn gl lv sq te), with no stop words, tokens separated by spaces; for sk, the
//                           chain Wikimedia documents for its SlovakStemmer: StandardTokenizer, LowerCaseFilter,
//                           SlovakStemmer
//   java Ref chars          prints the Java version, then every code point that Character.toLowerCase(int)
//                           changes ("L cp lower") and every decimal digit ("D cp value"), in hex
import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.CharArraySet;
import org.apache.lucene.analysis.LowerCaseFilter;
import org.apache.lucene.analysis.TokenFilter;
import org.apache.lucene.analysis.TokenStream;
import org.apache.lucene.analysis.Tokenizer;
import org.apache.lucene.analysis.standard.StandardTokenizer;
import org.apache.lucene.analysis.tokenattributes.CharTermAttribute;
import org.wikimedia.search.extra.analysis.slovak.SlovakStemmer;

public class Ref {
  public static void main(String[] args) throws Exception {
    PrintWriter out =
        new PrintWriter(new BufferedWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8)));
    if (args[0].equals("chars")) {
      out.println("java " + Runtime.version().feature());
      for (int cp = 0; cp <= Character.MAX_CODE_POINT; cp++) {
        int lower = Character.toLowerCase(cp);
        if (lower != cp) out.println("L " + Integer.toHexString(cp) + " " + Integer.toHexString(lower));
        if (Character.isDigit(cp)) out.println("D " + Integer.toHexString(cp) + " " + Character.getNumericValue(cp));
      }
      out.flush();
      return;
    }
    CharArraySet none = CharArraySet.EMPTY_SET;
    Analyzer analyzer =
        switch (args[0]) {
          case "bg" -> new org.apache.lucene.analysis.bg.BulgarianAnalyzer(none);
          case "bn" -> new org.apache.lucene.analysis.bn.BengaliAnalyzer(none);
          case "gl" -> new org.apache.lucene.analysis.gl.GalicianAnalyzer(none);
          case "lv" -> new org.apache.lucene.analysis.lv.LatvianAnalyzer(none);
          case "sq" -> new org.apache.lucene.analysis.sq.AlbanianAnalyzer(none);
          case "te" -> new org.apache.lucene.analysis.te.TeluguAnalyzer(none);
          case "sk" -> new Analyzer() {
            @Override
            protected TokenStreamComponents createComponents(String field) {
              Tokenizer source = new StandardTokenizer();
              return new TokenStreamComponents(source, new SlovakStemFilter(new LowerCaseFilter(source)));
            }
          };
          default -> throw new IllegalArgumentException(args[0]);
        };
    BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    for (String line; (line = in.readLine()) != null; ) {
      StringBuilder tokens = new StringBuilder();
      try (TokenStream ts = analyzer.tokenStream("f", line)) {
        CharTermAttribute term = ts.addAttribute(CharTermAttribute.class);
        ts.reset();
        while (ts.incrementToken()) {
          if (tokens.length() > 0) tokens.append(' ');
          tokens.append(term);
        }
        ts.end();
      }
      out.print(line);
      out.print('\t');
      out.println(tokens);
    }
    out.flush();
  }

  /** Wikimedia's SlovakStemmerFilter, without its OpenSearch annotations. */
  static final class SlovakStemFilter extends TokenFilter {
    private final CharTermAttribute term = addAttribute(CharTermAttribute.class);
    private final SlovakStemmer stemmer = new SlovakStemmer();

    SlovakStemFilter(TokenStream input) {
      super(input);
    }

    @Override
    public boolean incrementToken() throws java.io.IOException {
      if (!input.incrementToken()) return false;
      term.setLength(stemmer.stem(term.buffer(), term.length()));
      return true;
    }
  }
}
