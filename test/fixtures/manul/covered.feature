@bug:156 @url:http://127.0.0.1:4791/covered.html
Feature: A covered field is not typed into

  Scenario: An overlay sits on the field
    When I try to enter "Manul" as the name
    Then the name should not be "Manul"
