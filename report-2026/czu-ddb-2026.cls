% Layout and authoring commands for the 2026 distributed database report.
\NeedsTeXFormat{LaTeX2e}
\ProvidesClass{czu-ddb-2026}[2026/12/03 Distributed database course report]
\LoadClass[UTF8,a4paper,12pt,oneside,openany,fontset=none]{ctexbook}
\RequirePackage[top=25mm,bottom=21mm,left=21mm,right=21mm,
  headheight=12bp,headsep=11.35bp,footskip=17bp]{geometry}
\RequirePackage{fancyhdr}
\RequirePackage{tocloft}
\RequirePackage{array,tabularx,longtable}
\RequirePackage[table]{xcolor}
\RequirePackage{float,graphicx,caption,fvextra,amssymb}
\RequirePackage{gbt7714}
\RequirePackage[hidelinks,plainpages=false,unicode]{hyperref}

\IfFontExistsTF{Times New Roman}{\setmainfont{Times New Roman}}{}
\IfFontExistsTF{Consolas}{\setmonofont{Consolas}}{}
\IfFontExistsTF{SimSun}{
  \setCJKmainfont[BoldFont=SimHei,ItalicFont=KaiTi]{SimSun}
  \setCJKmonofont{SimSun}
  \setCJKfamilyfont{reportblack}[BoldFont=SimHei]{SimHei}
  \setCJKfamilyfont{reportkai}[BoldFont=KaiTi]{KaiTi}
}{
  \setCJKmainfont[Extension=.otf,BoldFont=FandolSong-Bold,
    ItalicFont=FandolKai-Regular]{FandolSong-Regular}
  \setCJKmonofont[Extension=.otf]{FandolSong-Regular}
  \setCJKfamilyfont{reportblack}[Extension=.otf,BoldFont=FandolHei-Bold]{FandolHei-Regular}
  \setCJKfamilyfont{reportkai}[Extension=.otf,BoldFont=FandolKai-Regular]{FandolKai-Regular}
}
\newcommand{\ReportHei}{\CJKfamily{reportblack}\bfseries}
\newcommand{\ReportKai}{\CJKfamily{reportkai}}
\renewcommand{\normalsize}{%
  \@setfontsize\normalsize{12bp}{20bp}%
  \abovedisplayskip=10bp plus2bp minus5bp
  \belowdisplayskip=\abovedisplayskip
  \abovedisplayshortskip=0bp plus3bp
  \belowdisplayshortskip=6bp plus3bp minus3bp
  \let\@listi\@listI}
\normalsize
\setlength{\parindent}{2\ccwd}
\setlength{\parskip}{0pt}
\raggedbottom

\ctexset{
  chapter = {name={第\space,\space 章},number=\arabic{chapter},
    format=\raggedright\ReportHei\fontsize{22bp}{26bp}\selectfont,
    beforeskip=0bp,afterskip=16bp,aftername=\hspace{1em}},
  section = {format=\raggedright\ReportHei\fontsize{16bp}{20bp}\selectfont,
    beforeskip=14bp,afterskip=8bp,aftername=\hspace{1em}},
  subsection = {format=\raggedright\ReportHei\fontsize{14bp}{18bp}\selectfont,
    beforeskip=10bp,afterskip=6bp,aftername=\hspace{1em}},
  appendix = {name={附录\space,},number=\Alph{chapter}},
  contentsname = 目\quad 录
}
\setcounter{tocdepth}{2}
\setcounter{secnumdepth}{2}
\renewcommand{\thefigure}{\thechapter-\arabic{figure}}
\renewcommand{\thetable}{\thechapter-\arabic{table}}
\renewcommand{\theequation}{\thechapter-\arabic{equation}}
\setlength{\cftchapnumwidth}{4.7em}
\cftsetindents{section}{2em}{2.8em}
\cftsetindents{subsection}{4em}{3.5em}
\setlength{\cftbeforechapskip}{2bp}
\renewcommand{\cftchapfont}{\bfseries}
\renewcommand{\cftchappagefont}{\normalfont}
\renewcommand{\cftchapleader}{\cftdotfill{\cftdotsep}}
\newcommand{\ReportPageNumber}{\fontsize{10.5bp}{12.5bp}\selectfont\thepage}
\fancypagestyle{plain}{%
  \fancyhf{}\fancyfoot[C]{\ReportPageNumber}%
  \renewcommand{\headrulewidth}{0pt}}
\fancypagestyle{reportfront}{%
  \fancyhf{}%
  \fancyhead[R]{\color{black!65}\fontsize{9bp}{11bp}\selectfont
    常州工学院 · 《分布式数据库开发》大作业报告}%
  \fancyfoot[C]{\ReportPageNumber}%
  \renewcommand{\headrulewidth}{0pt}}
\newcommand{\ReportFrontMatter}{%
  \clearpage\pagenumbering{Roman}\hypersetup{pageanchor=true}%
  \pagestyle{reportfront}}
\newcommand{\ReportMainMatter}{%
  \clearpage\pagenumbering{arabic}\pagestyle{plain}}
\newcommand{\ReportHeading}[2]{%
  \par\begingroup\centering\ReportHei\fontsize{#1bp}{1.2\dimexpr#1bp\relax}\selectfont
  #2\par\endgroup\vspace{12bp}}
\newcommand{\ReportContents}{%
  \clearpage\pdfbookmark[0]{目录}{report-contents}%
  \ReportHeading{22}{\contentsname}%
  \begingroup\fontsize{10.5bp}{14bp}\selectfont\@starttoc{toc}\endgroup}
\newcommand{\ReportUnnumbered}[1]{%
  \chapter*{#1}\addcontentsline{toc}{chapter}{#1}}

\newcommand{\ReportPending}[1]{%
  \par\noindent{\color{black!62}\ReportKai\fontsize{10.5bp}{16bp}\selectfont
  待写：#1}\par}
\newcommand{\ReportLabel}[1]{{\ReportHei #1}}
\newcommand{\ReportBox}{\ensuremath{\square}}
\newcommand{\ReportCheckedBox}{%
  \makebox[0pt][l]{\hspace{0.09em}\raisebox{0.2ex}{\scriptsize\ensuremath{\checkmark}}}%
  \ReportBox}
\newcommand{\ReportCell}[1]{\centering\arraybackslash\bfseries #1}
\newcolumntype{Y}{>{\raggedright\arraybackslash}X}
\newcolumntype{C}{>{\centering\arraybackslash}X}
\newcolumntype{P}[1]{>{\centering\arraybackslash}p{#1}}
\definecolor{ReportTableHead}{HTML}{EDEDED}
\DeclareCaptionLabelSeparator{reportspace}{\quad}
\captionsetup{font=small,labelsep=reportspace,justification=centering,
  tableposition=top,figureposition=bottom}
\newcommand{\ReportTableStyle}{%
  \fontsize{9bp}{12.5bp}\selectfont
  \renewcommand{\arraystretch}{1.22}\setlength{\tabcolsep}{4bp}}
\newcommand{\ReportTable}[4]{%
  \begin{table}[H]
  \caption{#1}\label{#2}\centering\ReportTableStyle
  \begin{tabularx}{\linewidth}{#3}
  #4
  \end{tabularx}
  \end{table}}
\newcommand{\ReportFigure}[4]{%
  \begin{figure}[H]
  \centering\includegraphics[width=#3\linewidth]{#4}%
  \caption{#1}\label{#2}
  \end{figure}}
\newcommand{\ReportFigureSlot}[4]{%
  \begin{figure}[H]
  \centering\fbox{%
    \parbox[c][#4][c]{#3}{\centering\ReportKai\color{black!62}待插图}}%
  \caption{#1}\label{#2}
  \end{figure}}
\DefineVerbatimEnvironment{reportcode}{Verbatim}{%
  fontsize=\fontsize{9bp}{12bp}\selectfont,frame=single,
  rulecolor=\color{black!25},fillcolor=\color{black!5},
  formatcom=\color{black}}

\newif\ifReportHasCitations
\newcommand{\reportcite}[1]{\global\ReportHasCitationstrue\citep{#1}}
\newcommand{\ReportBibliography}{%
  \ifReportHasCitations
    \renewcommand{\bibsection}{\ReportUnnumbered{参考文献}}%
    \bibliographystyle{gbt7714-numerical}\bibliography{references}%
  \else
    \ReportUnnumbered{参考文献}%
    \ReportPending{在 references.bib 中录入已核对的文献，并从正文引用。}%
  \fi}
