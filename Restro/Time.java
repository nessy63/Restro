// Inheritance example for Time values
class Time { int h, m, s; }
class TimeAdder extends Time {
    void addTime(Time t1, Time t2) {
        this.s = (t1.s + t2.s) % 60;
        this.m = (t1.m + t2.m + (t1.s + t2.s)/60) % 60;
        this.h = t1.h + t2.h + (t1.m + t2.m)/60;
        System.out.printf("%02d:%02d:%02d", h, m, s);
    }
